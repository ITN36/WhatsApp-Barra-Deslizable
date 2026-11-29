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
  jidNormalizedUser,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import ffmpegPath from 'ffmpeg-static';
import {
  CHATS_PAGE_SIZE,
  MESSAGES_PAGE_SIZE,
  addMessage,
  attachMediaUrl,
  canonicalizeChatId,
  clearStore,
  deleteSessionCache,
  flushSessionCacheSync,
  getChatHistoryAnchor,
  getChatMessages,
  getChatMessagesPage,
  getChats,
  getChatsPage,
  getMessageById,
  getRawMessage,
  loadSessionCache,
  mapWAStatusToAck,
  markChatAsRead,
  markMediaExpired,
  normalizeJid,
  refreshAllChatNames,
  registerJidAlias,
  resetMediaExpired,
  sanitizeMessageForClient,
  saveChatHistoryAnchor,
  saveMediaToCache,
  saveRawMessage,
  searchChats,
  selectRecentHistoryMessages,
  setOwnIdentity,
  updateMessageStatus,
  updateRawMessageMedia,
  upsertChats,
  upsertContacts,
  MEDIA_CACHE_DIR,
  clearMediaCache,
  ensureMediaCacheDir,
  findCachedMediaUrl,
} from './store.js';
import {
  RESTART_EXIT_CODE,
  applyUpdate,
  checkForUpdates,
  getCurrentReleaseNotes,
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
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MEDIA_HYDRATION_CONCURRENCY = 3;
const MEDIA_RETRY_DELAY_MS = 1500;
const baileysLogger = pino({ level: 'silent' });

const TRANSIENT_NETWORK_CODES = new Set([
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ERR_HTTP2_STREAM_ERROR',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

function isTransientNetworkError(err) {
  if (!err) {
    return false;
  }

  const candidates = [err, err.cause].filter(Boolean);
  for (const item of candidates) {
    const code = String(item?.code || '');
    const name = String(item?.name || '');
    const message = String(item?.message || '');

    if (TRANSIENT_NETWORK_CODES.has(code)) {
      return true;
    }
    if (
      name === 'ResponseContentLengthMismatchError' ||
      /UND_ERR_|terminated|ECONNRESET|ETIMEDOUT|socket hang up|Premature close|ContentLengthMismatch|undici|http2/i.test(
        `${name} ${code} ${message}`
      )
    ) {
      return true;
    }
  }

  return false;
}

process.on('uncaughtException', (err) => {
  if (isTransientNetworkError(err)) {
    console.warn(
      '[NET WARN] Error transitorio interceptado:',
      err?.message || String(err)
    );
    return;
  }

  console.error('[FATAL] uncaughtException:', err);
  if (err?.code === 'EADDRINUSE') {
    process.exit(1);
  }
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  if (isTransientNetworkError(err)) {
    console.warn(
      '[NET WARN] Error transitorio interceptado:',
      err.message || String(reason)
    );
    return;
  }

  console.error('[SERVER ERROR] unhandledRejection:', err.message || reason);
});

// Soporta tanto export default ESM (Baileys v7+) como interop CJS (Baileys v6)
const createWASocket =
  typeof makeWASocket === 'function' ? makeWASocket : makeWASocket.default;

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 50 * 1024 * 1024,
});

app.use(express.static(PUBLIC_DIR));

// Medios descargados persistentes (imágenes/audios) servidos desde disco local
ensureMediaCacheDir();
app.use(
  '/media-cache',
  express.static(MEDIA_CACHE_DIR, {
    maxAge: '7d',
    immutable: true,
    index: false,
    dotfiles: 'deny',
  })
);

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
  releaseNotes: getCurrentReleaseNotes(),
  currentReleaseNotes: getCurrentReleaseNotes(),
  checkedAt: null,
};

let activeSocket = null;
let reconnectTimer = null;
let updateCheckInterval = null;
let reconnectAttempts = 0;
let isConnecting = false;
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
  const currentReleaseNotes = getCurrentReleaseNotes();
  const remoteNotes = Array.isArray(result.releaseNotes)
    ? result.releaseNotes
    : [];
  updateState = {
    currentVersion: result.currentVersion,
    latestVersion: result.latestVersion,
    updateAvailable: Boolean(result.updateAvailable),
    releaseNotes: result.updateAvailable
      ? remoteNotes
      : currentReleaseNotes,
    currentReleaseNotes,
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
  const { chats, totalChats, hasMore } = getChatsPage(0, CHATS_PAGE_SIZE);
  target.emit('chats:init', { chats, totalChats, hasMore });
}

function emitChatsUpdate(target = io) {
  const { chats, totalChats, hasMore } = getChatsPage(0, CHATS_PAGE_SIZE);
  target.emit('chats:update', { chats, totalChats, hasMore });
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

function normalizeTimestamp(ts, { fallbackNow = false } = {}) {
  if (ts == null) {
    return fallbackNow ? Date.now() : 0;
  }

  let raw = ts;
  if (typeof raw === 'object') {
    if (typeof raw.toNumber === 'function') {
      raw = raw.toNumber();
    } else if (raw.low !== undefined) {
      raw = raw.low;
    }
  }

  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return fallbackNow ? Date.now() : 0;
  }

  // Normaliza segundos Unix (< 1e12) a milisegundos estándar
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

/**
 * Desenvuelve recursivamente envolturas Protobuf de Baileys (deviceSentMessage, ephemeralMessage,
 * viewOnceMessage, viewOnceMessageV2, editedMessage, etc.) devolviendo una copia normalizada
 * del WAMessage con `message` apuntando directamente al contenido real.
 */
function unwrapMessage(rawMsg) {
  if (!rawMsg || typeof rawMsg !== 'object') {
    return rawMsg;
  }

  let content = rawMsg.message ?? rawMsg;
  let depth = 0;

  while (content && typeof content === 'object' && depth < 10) {
    if (content.deviceSentMessage?.message) {
      content = content.deviceSentMessage.message;
    } else if (content.ephemeralMessage?.message) {
      content = content.ephemeralMessage.message;
    } else if (content.viewOnceMessage?.message) {
      content = content.viewOnceMessage.message;
    } else if (content.viewOnceMessageV2?.message) {
      content = content.viewOnceMessageV2.message;
    } else if (content.viewOnceMessageV2Extension?.message) {
      content = content.viewOnceMessageV2Extension.message;
    } else if (content.editedMessage?.message?.protocolMessage?.editedMessage) {
      content = content.editedMessage.message.protocolMessage.editedMessage;
    } else if (content.editedMessage?.message) {
      content = content.editedMessage.message;
    } else if (content.protocolMessage?.editedMessage) {
      content = content.protocolMessage.editedMessage;
    } else if (content.documentWithCaptionMessage?.message) {
      content = content.documentWithCaptionMessage.message;
    } else if (content.associatedChildMessage?.message) {
      content = content.associatedChildMessage.message;
    } else if (content.groupStatusMessage?.message) {
      content = content.groupStatusMessage.message;
    } else if (content.groupStatusMessageV2?.message) {
      content = content.groupStatusMessageV2.message;
    } else {
      break;
    }
    depth += 1;
  }

  const normalizedContent = content && typeof content === 'object' ? content : null;
  if ('message' in rawMsg) {
    return {
      ...rawMsg,
      message: normalizedContent,
    };
  }
  return { message: normalizedContent };
}

function extractQuotedMessage(content, { chatId = '' } = {}) {
  const contextInfo =
    content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo ||
    content?.audioMessage?.contextInfo ||
    content?.documentMessage?.contextInfo ||
    content?.stickerMessage?.contextInfo ||
    null;

  if (!contextInfo?.quotedMessage || !contextInfo?.stanzaId) {
    return null;
  }

  const unwrappedQuoted =
    unwrapMessage({ message: contextInfo.quotedMessage })?.message ||
    contextInfo.quotedMessage;

  let type = 'text';
  let text = '';

  if (unwrappedQuoted.imageMessage) {
    type = 'image';
    text =
      typeof unwrappedQuoted.imageMessage.caption === 'string' &&
      unwrappedQuoted.imageMessage.caption.trim()
        ? unwrappedQuoted.imageMessage.caption.trim()
        : '📷 Imagen';
  } else if (unwrappedQuoted.videoMessage) {
    type = 'video';
    text =
      typeof unwrappedQuoted.videoMessage.caption === 'string' &&
      unwrappedQuoted.videoMessage.caption.trim()
        ? unwrappedQuoted.videoMessage.caption.trim()
        : '🎥 Video';
  } else if (unwrappedQuoted.audioMessage) {
    type = 'audio';
    text = unwrappedQuoted.audioMessage.ptt ? '🎤 Nota de voz' : '🎵 Audio';
  } else if (unwrappedQuoted.stickerMessage) {
    type = 'sticker';
    text = '✨ Sticker';
  } else if (unwrappedQuoted.documentMessage) {
    type = 'document';
    text =
      unwrappedQuoted.documentMessage.fileName ||
      unwrappedQuoted.documentMessage.title ||
      '📄 Documento';
  } else if (
    typeof unwrappedQuoted.conversation === 'string' &&
    unwrappedQuoted.conversation.trim()
  ) {
    type = 'text';
    text = unwrappedQuoted.conversation.trim();
  } else if (
    typeof unwrappedQuoted.extendedTextMessage?.text === 'string' &&
    unwrappedQuoted.extendedTextMessage.text.trim()
  ) {
    type = 'text';
    text = unwrappedQuoted.extendedTextMessage.text.trim();
  } else {
    type = 'text';
    text = '💬 Mensaje';
  }

  let senderJid = '';
  const rawParticipant =
    contextInfo.participant ||
    contextInfo.participantPn ||
    contextInfo.participantAlt ||
    '';
  if (rawParticipant) {
    try {
      senderJid = jidNormalizedUser(rawParticipant);
    } catch {
      senderJid = normalizeJid(rawParticipant);
    }
  } else if (chatId && !chatId.endsWith('@g.us')) {
    senderJid = canonicalizeChatId(chatId) || chatId;
  }

  return {
    id: String(contextInfo.stanzaId),
    senderJid,
    type,
    text,
  };
}

function extractMessageContent(rawMsg, { chatId = '' } = {}) {
  const normalized = unwrapMessage(rawMsg);
  const content = normalized?.message;
  if (!content) {
    return null;
  }

  // Ignora contenedores vacíos albumMessage para no generar burbujas fantasma;
  // cada imageMessage hijo se procesa individualmente con su propio rawMsg.
  if (content.albumMessage && !content.imageMessage) {
    return null;
  }

  const quoted = extractQuotedMessage(content, { chatId });
  const attachQuoted = (payload) => (quoted ? { ...payload, quoted } : payload);

  // Evalúa imageMessage primero para garantizar clasificación obligatoria type: 'image'
  if (content.imageMessage) {
    const mimetype =
      typeof content.imageMessage.mimetype === 'string' &&
      content.imageMessage.mimetype.startsWith('image/')
        ? content.imageMessage.mimetype
        : 'image/jpeg';
    const caption =
      typeof content.imageMessage.caption === 'string'
        ? content.imageMessage.caption
        : '';

    const thumbnailUrl = extractThumbnailDataUrl(
      content.imageMessage.jpegThumbnail
    );

    return attachQuoted({
      kind: 'image',
      imageMessage: content.imageMessage,
      caption,
      mimetype,
      thumbnailUrl,
    });
  }

  if (typeof content.conversation === 'string' && content.conversation.length > 0) {
    return attachQuoted({ kind: 'text', text: content.conversation });
  }

  if (
    typeof content.extendedTextMessage?.text === 'string' &&
    content.extendedTextMessage.text.length > 0
  ) {
    return attachQuoted({ kind: 'text', text: content.extendedTextMessage.text });
  }

  if (content.stickerMessage) {
    return attachQuoted({ kind: 'text', text: '[Sticker]' });
  }

  if (content.audioMessage) {
    const mimetype =
      typeof content.audioMessage.mimetype === 'string' &&
      content.audioMessage.mimetype.startsWith('audio/')
        ? content.audioMessage.mimetype
        : 'audio/ogg; codecs=opus';
    const seconds = Math.max(
      0,
      Math.round(Number(content.audioMessage.seconds) || 0)
    );

    return attachQuoted({
      kind: 'audio',
      audioMessage: content.audioMessage,
      mimetype,
      seconds,
      ptt: Boolean(content.audioMessage.ptt),
    });
  }

  if (content.videoMessage) {
    const mimetype =
      typeof content.videoMessage.mimetype === 'string' &&
      content.videoMessage.mimetype.startsWith('video/')
        ? content.videoMessage.mimetype
        : 'video/mp4';
    const caption =
      typeof content.videoMessage.caption === 'string'
        ? content.videoMessage.caption
        : '';
    const thumbnailUrl = extractThumbnailDataUrl(
      content.videoMessage.jpegThumbnail
    );
    const seconds = Math.max(
      0,
      Math.round(Number(content.videoMessage.seconds) || 0)
    );

    return attachQuoted({
      kind: 'video',
      videoMessage: content.videoMessage,
      caption,
      mimetype,
      thumbnailUrl,
      seconds,
      gifPlayback: Boolean(content.videoMessage.gifPlayback),
    });
  }

  if (content.documentMessage) {
    const fileName =
      typeof content.documentMessage.fileName === 'string'
        ? content.documentMessage.fileName.trim()
        : '';
    return {
      kind: 'text',
      text: fileName ? `[Documento] ${fileName}` : '[Documento]',
    };
  }

  if (content.locationMessage || content.liveLocationMessage) {
    return { kind: 'text', text: '[Ubicación]' };
  }

  if (content.contactMessage || content.contactsArrayMessage) {
    return { kind: 'text', text: '[Contacto]' };
  }

  if (
    content.pollCreationMessage ||
    content.pollCreationMessageV2 ||
    content.pollCreationMessageV3
  ) {
    return { kind: 'text', text: '[Encuesta]' };
  }

  return null;
}

function extractThumbnailDataUrl(jpegThumbnail) {
  if (!jpegThumbnail) {
    return null;
  }

  try {
    let thumbBuf = null;
    if (Buffer.isBuffer(jpegThumbnail)) {
      thumbBuf = jpegThumbnail;
    } else if (jpegThumbnail instanceof Uint8Array) {
      thumbBuf = Buffer.from(jpegThumbnail);
    } else if (typeof jpegThumbnail === 'string' && jpegThumbnail.length > 0) {
      thumbBuf = jpegThumbnail.startsWith('data:image/')
        ? null
        : Buffer.from(jpegThumbnail, 'base64');
      if (jpegThumbnail.startsWith('data:image/')) {
        return jpegThumbnail;
      }
    } else if (typeof jpegThumbnail === 'object') {
      const bytes = Object.values(jpegThumbnail).filter((v) => typeof v === 'number');
      if (bytes.length > 0) {
        thumbBuf = Buffer.from(bytes);
      }
    }

    if (thumbBuf && thumbBuf.length > 0) {
      return `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;
    }
  } catch {
    return null;
  }

  return null;
}
function safeNormalizeJid(rawJid) {
  if (typeof rawJid !== 'string' || !rawJid.trim()) {
    return '';
  }
  try {
    return jidNormalizedUser(rawJid.trim()) || normalizeJid(rawJid);
  } catch {
    return normalizeJid(rawJid);
  }
}

function normalizeIncomingContactBatch(contacts = []) {
  return contacts.map((c) => {
    const rawPhone =
      typeof c?.phoneNumber === 'string' ? c.phoneNumber.trim() : '';
    const normalizedPhone = rawPhone
      ? rawPhone.includes('@')
        ? safeNormalizeJid(rawPhone)
        : rawPhone
      : undefined;

    return {
      id: safeNormalizeJid(c?.id) || c?.id,
      lid: safeNormalizeJid(c?.lid) || c?.lid,
      phoneNumber: normalizedPhone,
      name: c?.name,
      notify: c?.notify,
      verifiedName: c?.verifiedName,
    };
  });
}

function resolveIncomingChatId(waMessage) {
  const key = waMessage?.key;
  if (!key) {
    return null;
  }
  const primary = safeNormalizeJid(key.remoteJid) || key.remoteJid;
  const alt = safeNormalizeJid(key.remoteJidAlt) || key.remoteJidAlt;

  if (typeof primary === 'string' && typeof alt === 'string' && alt) {
    const unified = registerJidAlias(primary, alt);
    if (unified) {
      return unified;
    }
  }

  return canonicalizeChatId(primary);
}

function extractGroupSender(msg, normalizedMsg) {
  const candidates = [
    normalizedMsg?.key?.participantPn,
    msg?.key?.participantPn,
    normalizedMsg?.key?.participantAlt,
    msg?.key?.participantAlt,
    normalizedMsg?.key?.participant,
    msg?.key?.participant,
    normalizedMsg?.participant,
    msg?.participant,
  ]
    .map((value) => safeNormalizeJid(value))
    .filter(Boolean);

  const phoneJid =
    candidates.find((jid) => jid.endsWith('@s.whatsapp.net')) || '';
  const lidJid = candidates.find((jid) => jid.endsWith('@lid')) || '';

  return {
    senderJid: phoneJid || candidates[0] || '',
    senderLid: lidJid,
  };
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

function parseIncomingAudioPayload(
  base64Data,
  fallbackMime = 'audio/ogg; codecs=opus'
) {
  if (typeof base64Data !== 'string' || !base64Data.trim()) {
    return null;
  }

  let mimetype =
    typeof fallbackMime === 'string' && fallbackMime.trim().startsWith('audio/')
      ? fallbackMime.trim()
      : 'audio/ogg; codecs=opus';
  let rawBase64 = base64Data.trim();

  if (rawBase64.startsWith('data:')) {
    const commaIndex = rawBase64.indexOf(',');
    if (commaIndex === -1) {
      return null;
    }
    const header = rawBase64.slice(5, commaIndex).trim();
    const body = rawBase64.slice(commaIndex + 1).trim();
    const base64MarkerMatch = header.match(/;\s*base64\s*$/i);
    if (!base64MarkerMatch) {
      return null;
    }
    const extractedMime = header.slice(0, base64MarkerMatch.index).trim();
    if (!extractedMime.toLowerCase().startsWith('audio/')) {
      return null;
    }
    mimetype = extractedMime;
    rawBase64 = body;
  }

  const compactBase64 = rawBase64.replace(/\s+/g, '');
  if (!compactBase64) {
    return null;
  }

  const buffer = Buffer.from(compactBase64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_AUDIO_BYTES) {
    return null;
  }

  return {
    buffer,
    mimetype,
    mediaUrl: `data:${mimetype};base64,${buffer.toString('base64')}`,
  };
}

/**
 * Transcodifica un buffer de audio (ej. WebM/Opus de Chrome/Brave) a contenedor Ogg/Opus real
 * usando el binario portable de ffmpeg-static. Si ya inicia con `OggS`, lo devuelve sin reconvertir.
 */
export async function convertAudioToOggOpus(inputBuffer, timeoutMs = 15000) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('Buffer de audio vacío para transcodificar.');
  }

  if (
    inputBuffer.length >= 4 &&
    inputBuffer.subarray(0, 4).toString('ascii') === 'OggS'
  ) {
    return inputBuffer;
  }

  if (!ffmpegPath) {
    throw new Error('No se encontró el binario de ffmpeg-static.');
  }

  return new Promise((resolve, reject) => {
    const args = [
      '-i',
      'pipe:0',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-vbr',
      'on',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-f',
      'ogg',
      'pipe:1',
    ];

    const proc = spawn(ffmpegPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      proc.kill('SIGKILL');
      reject(
        new Error(
          `Timeout (${timeoutMs}ms) al transcodificar audio a Ogg/Opus.`
        )
      );
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => {
      stdoutChunks.push(chunk);
    });

    proc.stderr.on('data', (chunk) => {
      stderrChunks.push(chunk);
    });

    proc.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Error al iniciar FFmpeg: ${err.message}`));
    });

    proc.stdin.on('error', (err) => {
      if (!settled && err?.code !== 'EPIPE') {
        console.warn('[AUDIO WARN] Error en stdin de FFmpeg:', err.message);
      }
    });

    proc.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code !== 0) {
        const tail = stderrText.split(/\r?\n/).slice(-3).join(' | ');
        console.error(`[AUDIO ERROR] FFmpeg terminó con código ${code}: ${tail}`);
        reject(new Error(`FFmpeg falló (código ${code}): ${tail || 'sin detalle'}`));
        return;
      }

      const outputBuffer = Buffer.concat(stdoutChunks);
      if (
        outputBuffer.length < 4 ||
        outputBuffer.subarray(0, 4).toString('ascii') !== 'OggS'
      ) {
        console.error(
          `[AUDIO ERROR] Salida FFmpeg inválida (${outputBuffer.length}B): ${stderrText}`
        );
        reject(new Error('La salida transcodificada no tiene cabecera OggS válida.'));
        return;
      }

      resolve(outputBuffer);
    });

    proc.stdin.end(inputBuffer);
  });
}

function parseIncomingVideoPayload(base64Data, fallbackMime = 'video/mp4') {
  if (typeof base64Data !== 'string' || !base64Data.trim()) {
    return null;
  }

  let mimetype =
    typeof fallbackMime === 'string' && fallbackMime.trim().startsWith('video/')
      ? fallbackMime.trim()
      : 'video/mp4';
  let rawBase64 = base64Data.trim();

  const dataUrlMatch = rawBase64.match(
    /^data:(video\/[a-zA-Z0-9.+_-]+(?:\s*;\s*codecs=[^;,]+)?);base64,(.+)$/s
  );
  if (dataUrlMatch) {
    mimetype = dataUrlMatch[1].trim();
    rawBase64 = dataUrlMatch[2];
  }

  if (!mimetype.startsWith('video/')) {
    return null;
  }

  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_VIDEO_BYTES) {
    return null;
  }

  return {
    buffer,
    mimetype,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectStreamToBuffer(stream, maxBytes = MAX_IMAGE_BYTES) {
  return new Promise((resolve, reject) => {
    if (!stream || typeof stream.on !== 'function') {
      reject(new Error('Stream de descarga multimedia inválido'));
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.removeListener('close', onClose);
    };

    const fail = (err) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      try {
        stream.destroy?.();
      } catch {
        // Ignorar errores al destruir el stream
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const onError = (err) => fail(err);

    const onData = (chunk) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(new Error(`El archivo excede el límite permitido (${maxBytes}B)`));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, totalBytes));
    };

    const onClose = () => {
      if (!settled) {
        fail(new Error('Stream cerrado prematuramente durante la descarga'));
      }
    };

    // Adjunta el listener de error inmediatamente para impedir Unhandled 'error' event
    stream.on('error', onError);
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('close', onClose);
  });
}

function getHttpStatusFromError(err) {
  return (
    err?.status ??
    err?.output?.statusCode ??
    err?.data?.statusCode ??
    err?.cause?.status ??
    err?.cause?.output?.statusCode ??
    null
  );
}

function isExplicitCdn404Or410(err) {
  if (!err || isTransientNetworkError(err)) {
    return false;
  }
  const status = getHttpStatusFromError(err);
  if (status === 404 || status === 410) {
    return true;
  }
  const text = `${err?.name || ''} ${err?.code || ''} ${err?.message || ''} ${
    err?.cause?.message || ''
  }`;
  return /\b404\b|\b410\b|status code 404|status code 410/i.test(text);
}

function isExplicitNotFoundOrExpiredError(err) {
  if (!err || isTransientNetworkError(err)) {
    return false;
  }
  if (isExplicitCdn404Or410(err)) {
    return true;
  }
  const text = `${err?.name || ''} ${err?.code || ''} ${err?.message || ''} ${
    err?.cause?.message || ''
  }`;
  return /Media re-upload failed by device|item-not-found|not[\s_-]?found|expired/i.test(
    text
  );
}

/**
 * Descarga multimedia vía stream con manejo explícito de eventos 'error',
 * re-subida vía `sock.updateMediaMessage` ante URLs expiradas,
 * marcando `mediaExpired: true` únicamente ante 404/410 confirmados cuando `updateMediaMessage` también falla por recurso expirado/no encontrado.
 */
async function safeDownloadMedia(
  rawMsg,
  retries = 1,
  maxBytes = MAX_IMAGE_BYTES,
  { chatId = null, messageId = null, preferRefresh = false } = {}
) {
  let currentMsg = unwrapMessage(rawMsg);
  const msgId = currentMsg?.key?.id || rawMsg?.key?.id || messageId || 'sin-id';

  if (!currentMsg?.message) {
    console.error(`[MEDIA FAIL] id=${msgId} motivo=Mensaje vacío tras unwrapMessage`);
    return null;
  }

  let reuploadAttempted = false;

  if (preferRefresh && activeSocket && sessionState.connected) {
    reuploadAttempted = true;
    try {
      const refreshedMsg = await activeSocket.updateMediaMessage(currentMsg);
      if (refreshedMsg?.message) {
        currentMsg = unwrapMessage(refreshedMsg);
        if (chatId && messageId) {
          updateRawMessageMedia(chatId, messageId, currentMsg);
        }
      }
    } catch (refreshErr) {
      console.warn(
        `[MEDIA REUPLOAD] id=${msgId} refresco previo falló (${
          refreshErr?.message || refreshErr
        }); intentando descarga directa...`
      );
    }
  }

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const reuploadRequest =
      activeSocket && sessionState.connected
        ? (message) => activeSocket.updateMediaMessage(message)
        : undefined;

    try {
      const stream = await downloadMediaMessage(
        currentMsg,
        'stream',
        {},
        {
          logger: baileysLogger,
          reuploadRequest,
        }
      );

      const buffer = await collectStreamToBuffer(stream, maxBytes);
      if (Buffer.isBuffer(buffer) && buffer.length > 0) {
        return buffer;
      }

      throw new Error('Buffer vacío recibido del CDN');
    } catch (err) {
      const reason = err?.cause?.code || err?.code || err?.message || String(err);

      if (isTransientNetworkError(err) || !activeSocket || !sessionState.connected) {
        if (attempt < retries) {
          console.warn(
            `[NET WARN] Descarga interrumpida id=${msgId} (${reason}). Reintentando en ${MEDIA_RETRY_DELAY_MS}ms...`
          );
          await sleep(MEDIA_RETRY_DELAY_MS);
          continue;
        }
        console.error(`[MEDIA FAIL] id=${msgId} motivo=${reason}`);
        return null;
      }

      const explicit404Or410 = isExplicitCdn404Or410(err);
      if (
        /Media re-upload failed by device/i.test(reason) &&
        explicit404Or410
      ) {
        console.warn(`[MEDIA EXPIRED] id=${msgId} motivo=${reason}`);
        if (chatId && messageId) {
          markMediaExpired(chatId, messageId);
        }
        return null;
      }

      const canAttemptRefresh =
        explicit404Or410 || /Failed to fetch stream/i.test(reason);

      if (canAttemptRefresh && !reuploadAttempted) {
        reuploadAttempted = true;
        console.warn(
          `[MEDIA REUPLOAD] id=${msgId} error CDN (${reason}). Solicitando re-subida al teléfono...`
        );
        try {
          const updatedMsg = await activeSocket.updateMediaMessage(currentMsg);
          if (!updatedMsg?.message) {
            throw new Error('updateMediaMessage no devolvió un mensaje válido');
          }
          currentMsg = unwrapMessage(updatedMsg);
          if (chatId && messageId) {
            updateRawMessageMedia(chatId, messageId, currentMsg);
          }
          attempt = Math.max(attempt - 1, -1);
          continue;
        } catch (reuploadErr) {
          const reuploadReason = reuploadErr?.message || String(reuploadErr);
          if (
            explicit404Or410 &&
            isExplicitNotFoundOrExpiredError(reuploadErr) &&
            chatId &&
            messageId
          ) {
            console.warn(
              `[MEDIA EXPIRED] id=${msgId} CDN 404/410 y re-subida rechazada (${reuploadReason})`
            );
            markMediaExpired(chatId, messageId);
          } else {
            console.warn(
              `[NET WARN] id=${msgId} re-subida sin expiración confirmada (${reuploadReason})`
            );
          }
          return null;
        }
      }

      if (reuploadAttempted && explicit404Or410) {
        console.warn(
          `[MEDIA EXPIRED] id=${msgId} descarga falló con 404/410 tras re-subida (${reason})`
        );
        if (chatId && messageId) {
          markMediaExpired(chatId, messageId);
        }
        return null;
      }

      if (attempt < retries) {
        console.warn(
          `[NET WARN] Descarga interrumpida id=${msgId} (${reason}). Reintentando en ${MEDIA_RETRY_DELAY_MS}ms...`
        );
        await sleep(MEDIA_RETRY_DELAY_MS);
        continue;
      }

      console.error(`[MEDIA FAIL] id=${msgId} motivo=${reason}`);
      return null;
    }
  }

  return null;
}

/**
 * Descarga bajo demanda los buffers de imágenes y audios pendientes dentro de un bloque paginado (<= 30 mensajes),
 * cachea los Data URLs resueltos en store.js y omite rawMsg antes de emitir por Socket.io.
 */
async function hydrateMediaBatch(
  chatId,
  messagesBatch = [],
  { forceRetry = false, refreshBeforeRetry = false } = {}
) {
  if (!Array.isArray(messagesBatch) || messagesBatch.length === 0) {
    return [];
  }

  const hydrated = messagesBatch.map((msg) => ({ ...msg }));
  const pendingIndices = [];

  for (let i = 0; i < hydrated.length; i += 1) {
    const msg = hydrated[i];
    const isSupportedMedia =
      msg?.type === 'image' || msg?.type === 'audio' || msg?.type === 'video';
    if (!isSupportedMedia) {
      continue;
    }

    if (msg.type === 'video' && !msg.mediaUrl) {
      const cachedVideoUrl = msg.id ? findCachedMediaUrl(msg.id) : null;
      if (cachedVideoUrl) {
        const updated = attachMediaUrl(
          chatId,
          msg.id,
          cachedVideoUrl,
          msg.mimetype || 'video/mp4'
        );
        io.emit('message:media-updated', {
          ok: true,
          chatId,
          messageId: msg.id,
          type: 'video',
          mimetype: msg.mimetype || 'video/mp4',
          mediaUrl: cachedVideoUrl,
          isThumbnail: false,
        });
        hydrated[i] = updated || {
          ...msg,
          mediaUrl: cachedVideoUrl,
          mediaExpired: false,
          canRetry: false,
        };
        continue;
      }
      if (!forceRetry) {
        continue;
      }
    }

    if (!msg.rawMsg) {
      continue;
    }

    const needsDownload =
      msg.type === 'image'
        ? !msg.mediaUrl || Boolean(msg.isThumbnail)
        : !msg.mediaUrl;
    const eligible = forceRetry
      ? needsDownload
      : needsDownload && (!msg.mediaExpired || Boolean(msg.isThumbnail));

    if (eligible) {
      pendingIndices.push(i);
    }
  }

  if (pendingIndices.length > 0) {
    let cursor = 0;
    const workerCount = Math.min(MEDIA_HYDRATION_CONCURRENCY, pendingIndices.length);

    const runWorker = async () => {
      while (cursor < pendingIndices.length) {
        const currentIndex = pendingIndices[cursor];
        cursor += 1;
        const msg = hydrated[currentIndex];
        const unwrappedRawMsg = unwrapMessage(msg.rawMsg);
        const isAudio = msg.type === 'audio';
        const isVideo = msg.type === 'video';
        const mediaNode = isAudio
          ? unwrappedRawMsg?.message?.audioMessage
          : isVideo
            ? unwrappedRawMsg?.message?.videoMessage
            : unwrappedRawMsg?.message?.imageMessage;

        if (!mediaNode) {
          console.error(
            `[MEDIA FAIL] id=${msg.id} motivo=${isAudio ? 'audioMessage' : isVideo ? 'videoMessage' : 'imageMessage'} no encontrado tras unwrapMessage`
          );
          hydrated[currentIndex] = {
            ...msg,
            mediaExpired: !msg.mediaUrl,
            canRetry: false,
          };
          continue;
        }

        const maxBytes = isVideo
          ? MAX_VIDEO_BYTES
          : isAudio
            ? MAX_AUDIO_BYTES
            : MAX_IMAGE_BYTES;
        const buffer = await safeDownloadMedia(unwrappedRawMsg, 1, maxBytes, {
          chatId,
          messageId: msg.id,
          preferRefresh: Boolean(refreshBeforeRetry),
        });

        if (
          Buffer.isBuffer(buffer) &&
          buffer.length > 0 &&
          buffer.length <= maxBytes
        ) {
          const safeMime =
            msg.mimetype ||
            (isVideo
              ? 'video/mp4'
              : isAudio
                ? 'audio/ogg; codecs=opus'
                : 'image/jpeg');
          const dataUrl = persistMediaBuffer(msg.id, buffer, safeMime);
          const updated = attachMediaUrl(chatId, msg.id, dataUrl, safeMime);
          console.log(
            `[MEDIA OK] id=${msg.id} type=${msg.type} chat=${chatId} size=${buffer.length}B`
          );
          io.emit('message:media-updated', {
            ok: true,
            chatId,
            messageId: msg.id,
            type: msg.type,
            mimetype: safeMime,
            mediaUrl: dataUrl,
            isThumbnail: false,
          });
          hydrated[currentIndex] = updated || {
            ...msg,
            mediaUrl: dataUrl,
            mimetype: safeMime,
            isThumbnail: false,
            mediaExpired: false,
            canRetry: false,
          };
        } else {
          const storedAfter = getChatMessages(chatId, { includeRaw: true }).find(
            (item) => item.id === msg.id
          );
          const isPermanentlyExpired = Boolean(storedAfter?.mediaExpired);
          hydrated[currentIndex] = {
            ...msg,
            mediaExpired: isPermanentlyExpired || !msg.mediaUrl,
            canRetry: !isPermanentlyExpired && Boolean(storedAfter?.rawMsg ?? msg.rawMsg),
          };
        }
      }
    };

    await Promise.allSettled(
      Array.from({ length: workerCount }, () => runWorker())
    );
  }

  return hydrated.map((msg) => sanitizeMessageForClient(msg, chatId));
}

const mediaHydrationInFlight = new Set();

/**
 * Guarda el buffer en media_cache/ y devuelve la URL ligera `/media-cache/<id>.<ext>`.
 * Si el disco falla, usa Data URL como respaldo para no perder la imagen/audio en pantalla.
 */
function persistMediaBuffer(messageId, buffer, mimetype) {
  const lightUrl = saveMediaToCache(messageId, buffer, mimetype);
  if (lightUrl) {
    return lightUrl;
  }
  return `data:${mimetype};base64,${buffer.toString('base64')}`;
}

/**
 * Serializa de inmediato un lote de mensajes (texto, metadatos, miniaturas y medios ya cacheados)
 * sin esperar ninguna descarga; marca `mediaPending` en medios que se hidratarán en segundo plano.
 */
function serializeBatchTextFirst(chatId, messagesBatch = []) {
  return messagesBatch.map((msg) => {
    const clean = sanitizeMessageForClient(msg, chatId);
    const isMedia = msg?.type === 'image' || msg?.type === 'audio';
    const needsDownload =
      isMedia &&
      Boolean(msg.rawMsg) &&
      !msg.mediaExpired &&
      (msg.type === 'image' ? !msg.mediaUrl || Boolean(msg.isThumbnail) : !msg.mediaUrl);
    return needsDownload ? { ...clean, mediaPending: true } : clean;
  });
}

/**
 * Dispara hidratación multimedia en segundo plano (sin await bloqueante).
 * Cada medio resuelto se emite con 'message:media-updated' conforme termina.
 */
function hydrateMediaInBackground(chatId, messagesBatch = []) {
  const candidates = messagesBatch.filter((msg) => {
    if (!msg?.id || !msg.rawMsg) {
      return false;
    }
    if (msg.type !== 'image' && msg.type !== 'audio') {
      return false;
    }
    if (mediaHydrationInFlight.has(`${chatId}:${msg.id}`)) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) {
    return;
  }

  for (const msg of candidates) {
    mediaHydrationInFlight.add(`${chatId}:${msg.id}`);
  }

  hydrateMediaBatch(chatId, candidates)
    .then((results) => {
      // Notifica los medios que no pudieron resolverse para detener el indicador de carga
      for (const item of results || []) {
        if (!item?.id) {
          continue;
        }
        const unresolved =
          item.type === 'image'
            ? !item.mediaUrl || Boolean(item.isThumbnail)
            : !item.mediaUrl;
        if (unresolved) {
          io.emit('message:media-updated', {
            ok: false,
            chatId,
            messageId: item.id,
            type: item.type,
            mediaUrl: null,
            mediaExpired: Boolean(item.mediaExpired),
            canRetry: item.canRetry !== undefined ? Boolean(item.canRetry) : !item.mediaExpired,
          });
        }
      }
    })
    .catch((error) => {
      console.warn('[MEDIA WARN] Hidratación en segundo plano falló:', error?.message || error);
    })
    .finally(() => {
      for (const msg of candidates) {
        mediaHydrationInFlight.delete(`${chatId}:${msg.id}`);
      }
    });
}

async function requestOnDemandChatHistory(chatId) {
  if (!activeSocket || !sessionState.connected) {
    return {
      requested: false,
      message: 'WhatsApp no está conectado actualmente.',
    };
  }

  if (typeof activeSocket.fetchMessageHistory !== 'function') {
    return {
      requested: false,
      message: 'Tu versión de Baileys no soporta fetchMessageHistory.',
    };
  }

  const anchor = getChatHistoryAnchor(chatId);
  if (!anchor?.key) {
    return {
      requested: false,
      message:
        'No hay mensajes previos en caché para este chat (envía o recibe uno, o revincula el QR).',
    };
  }

  try {
    await activeSocket.fetchMessageHistory(50, anchor.key, anchor.timestamp);
    return {
      requested: true,
      message: 'Cargando mensajes desde WhatsApp...',
    };
  } catch (err) {
    console.warn('[SYNC WARN] fetchMessageHistory falló:', err?.message || err);
    return {
      requested: false,
      message: 'No se pudo solicitar el historial en este momento.',
    };
  }
}

async function rehydratePendingMediaForOpenChats() {
  const openChatIds = new Set();
  for (const connectedSocket of io.sockets.sockets.values()) {
    if (connectedSocket.data?.activeChatId) {
      openChatIds.add(connectedSocket.data.activeChatId);
    }
  }

  for (const chatId of openChatIds) {
    const page = getChatMessagesPage(chatId, 0, MESSAGES_PAGE_SIZE, {
      includeRaw: true,
    });
    const hasPendingMedia = page.messages.some(
      (msg) =>
        (msg?.type === 'image' || msg?.type === 'audio') &&
        msg.rawMsg &&
        (!msg.mediaUrl || msg.isThumbnail)
    );
    if (hasPendingMedia) {
      await hydrateMediaBatch(page.chatId, page.messages, { forceRetry: true });
    }
  }
}

async function emitOpenChatHistories(filterChatIds = null) {
  for (const connectedSocket of io.sockets.sockets.values()) {
    const openChatId = connectedSocket.data?.activeChatId;
    if (!openChatId) {
      continue;
    }
    if (filterChatIds && !filterChatIds.has(openChatId)) {
      continue;
    }
    const page = getChatMessagesPage(openChatId, 0, MESSAGES_PAGE_SIZE, {
      includeRaw: true,
    });
    const textFirstMessages = serializeBatchTextFirst(page.chatId, page.messages);
    connectedSocket.emit('chat:history', {
      chatId: page.chatId,
      messages: textFirstMessages,
      totalMessages: page.totalMessages,
      hasMore: page.hasMore,
      isLiveRefresh: true,
    });
    hydrateMediaInBackground(page.chatId, page.messages);
  }
}

async function handleIncomingWAMessages(
  messages = [],
  {
    emitRealtime = false,
    incrementUnread = false,
    downloadImages = true,
  } = {}
) {
  let hasChanges = false;
  const touchedChatIds = new Set();

  for (const msg of messages) {
    const chatId = resolveIncomingChatId(msg);
    if (!chatId || !msg?.message) {
      continue;
    }

    const normalizedMsg = unwrapMessage(msg);
    if (!normalizedMsg?.message) {
      continue;
    }

    if (normalizedMsg.key?.id) {
      saveRawMessage(chatId, normalizedMsg.key.id, normalizedMsg.message);
    }

    const extracted = extractMessageContent(normalizedMsg, { chatId });
    if (!extracted) {
      continue;
    }

    const fromMe = Boolean(normalizedMsg.key?.fromMe);
    const isGroupChat = chatId.endsWith('@g.us');
    const { senderJid, senderLid } =
      isGroupChat && !fromMe
        ? extractGroupSender(msg, normalizedMsg)
        : { senderJid: '', senderLid: '' };
    const senderPushName =
      normalizedMsg.pushName || msg.pushName || '';

    if (
      isGroupChat &&
      !fromMe &&
      senderLid &&
      senderJid &&
      senderLid !== senderJid &&
      senderJid.endsWith('@s.whatsapp.net')
    ) {
      upsertContacts([
        {
          id: senderJid,
          lid: senderLid,
          phoneNumber: senderJid,
          ...(senderPushName ? { notify: senderPushName } : {}),
        },
      ]);
    } else if (isGroupChat && !fromMe && (senderJid || senderLid) && senderPushName) {
      upsertContacts([
        {
          id: senderJid || senderLid,
          ...(senderLid ? { lid: senderLid } : {}),
          notify: senderPushName,
        },
      ]);
    }

    const messageTimestamp = normalizeTimestamp(normalizedMsg.messageTimestamp, {
      fallbackNow: true,
    });
    const chatIsOpen = isChatOpenInAnyClient(chatId);
    const shouldCountUnread = incrementUnread && !fromMe && !chatIsOpen;
    const baseOptions = {
      pushName: senderPushName,
      incrementUnread: shouldCountUnread,
      waKey: normalizedMsg.key,
    };

    const senderFields =
      isGroupChat && !fromMe
        ? {
            ...(senderJid ? { senderJid } : {}),
            ...(senderLid ? { senderLid } : {}),
            ...(senderPushName ? { pushName: senderPushName } : {}),
            ...(extracted.quoted ? { quoted: extracted.quoted } : {}),
          }
        : {
            ...(extracted.quoted ? { quoted: extracted.quoted } : {}),
          };

    let result = { added: false, message: null, chat: null };

    if (extracted.kind === 'image') {
      let resolvedMediaUrl = null;
      let isThumbnail = false;
      let rawMsgRef = normalizedMsg;

      if (downloadImages) {
        const buffer = await safeDownloadMedia(normalizedMsg, 1);
        if (
          Buffer.isBuffer(buffer) &&
          buffer.length > 0 &&
          buffer.length <= MAX_IMAGE_BYTES
        ) {
          resolvedMediaUrl = persistMediaBuffer(
            normalizedMsg.key?.id,
            buffer,
            extracted.mimetype
          );
          rawMsgRef = null;
        }
      }

      if (!resolvedMediaUrl && extracted.thumbnailUrl) {
        resolvedMediaUrl = extracted.thumbnailUrl;
        isThumbnail = true;
      }

      result = addMessage(
        chatId,
        {
          id: normalizedMsg.key?.id,
          fromMe,
          type: 'image',
          text: extracted.caption,
          mediaUrl: resolvedMediaUrl,
          mimetype: extracted.mimetype,
          isThumbnail,
          mediaExpired: false,
          rawMsg: rawMsgRef,
          ...senderFields,
          timestamp: messageTimestamp,
          status: fromMe ? mapWAStatusToAck(normalizedMsg.status) || 'sent' : undefined,
        },
        baseOptions
      );
    } else if (extracted.kind === 'audio') {
      let resolvedMediaUrl = null;
      let rawMsgRef = normalizedMsg;

      if (downloadImages) {
        const buffer = await safeDownloadMedia(normalizedMsg, 1, MAX_AUDIO_BYTES);
        if (
          Buffer.isBuffer(buffer) &&
          buffer.length > 0 &&
          buffer.length <= MAX_AUDIO_BYTES
        ) {
          resolvedMediaUrl = persistMediaBuffer(
            normalizedMsg.key?.id,
            buffer,
            extracted.mimetype
          );
          rawMsgRef = null;
        }
      }

      result = addMessage(
        chatId,
        {
          id: normalizedMsg.key?.id,
          fromMe,
          type: 'audio',
          text: '',
          mediaUrl: resolvedMediaUrl,
          mimetype: extracted.mimetype,
          seconds: extracted.seconds,
          ptt: extracted.ptt,
          mediaExpired: false,
          rawMsg: rawMsgRef,
          ...senderFields,
          timestamp: messageTimestamp,
          status: fromMe ? mapWAStatusToAck(normalizedMsg.status) || 'sent' : undefined,
        },
        baseOptions
      );
    } else if (extracted.kind === 'video') {
      const cachedVideoUrl = normalizedMsg.key?.id
        ? findCachedMediaUrl(normalizedMsg.key.id)
        : null;

      result = addMessage(
        chatId,
        {
          id: normalizedMsg.key?.id,
          fromMe,
          type: 'video',
          text: extracted.caption,
          mediaUrl: cachedVideoUrl,
          thumbnailUrl: extracted.thumbnailUrl || null,
          mimetype: extracted.mimetype,
          seconds: extracted.seconds,
          gifPlayback: extracted.gifPlayback,
          mediaExpired: false,
          rawMsg: cachedVideoUrl ? null : normalizedMsg,
          ...senderFields,
          timestamp: messageTimestamp,
          status: fromMe ? mapWAStatusToAck(normalizedMsg.status) || 'sent' : undefined,
        },
        baseOptions
      );
    } else {
      result = addMessage(
        chatId,
        {
          id: normalizedMsg.key?.id,
          fromMe,
          type: 'text',
          text: extracted.text,
          ...senderFields,
          timestamp: messageTimestamp,
          status: fromMe ? mapWAStatusToAck(normalizedMsg.status) || 'sent' : undefined,
        },
        baseOptions
      );
    }

    if (result.added) {
      hasChanges = true;
      touchedChatIds.add(chatId);
    } else if (result.updated) {
      touchedChatIds.add(chatId);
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
    } else if (emitRealtime && result.updated && result.message?.id) {
      io.emit('message:ack', {
        ok: result.message.status !== 'error',
        chatId,
        messageId: result.message.id,
        status: result.message.status || 'sent',
        message: result.message,
      });
    }
  }

  if (emitRealtime && hasChanges) {
    emitChatsUpdate();
  }

  return { hasChanges, touchedChatIds };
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

  socket.on('server:restart', async (payloadOrAck, maybeAck) => {
    const ack = typeof payloadOrAck === 'function' ? payloadOrAck : maybeAck;
    const reply = (res) => {
      if (typeof ack === 'function') {
        ack(res);
      }
    };

    try {
      console.log('[SERVER] Reinicio solicitado desde la interfaz web...');
      emitConnectionState('reconnecting');
      io.emit('status', { connected: false, restarting: true });

      // 1. Guardar estado actual de forma atómica
      flushSessionCacheSync();

      // 2. Cerrar socket de Baileys y limpiar timers/listeners
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempts = 0;
      const prevSocket = activeSocket;
      activeSocket = null;
      sessionState.connected = false;
      if (prevSocket) {
        teardownSocket(prevSocket);
      }
      isConnecting = false;

      // 3. Recargar y re-normalizar caché y contactos en memoria
      clearStore();
      const restored = loadSessionCache();
      refreshAllChatNames();
      console.log(
        '[SERVER] Socket cerrado y caché recargado. Reconectando a WhatsApp...'
      );

      // 4. Re-emitir chats iniciales y arrancar WhatsApp de nuevo
      emitChatsInit();
      await startWhatsApp();

      reply({ ok: true, restored });
    } catch (error) {
      console.error('[SERVER] Error en reinicio en caliente:', error?.message || error);
      reply({
        ok: false,
        error: error?.message || 'No se pudo reiniciar la conexión.',
      });
    }
  });

  socket.on('chats:load-more', (payload, ack) => {
    const offset = Number.parseInt(payload?.offset, 10) || 0;
    const limit = Number.parseInt(payload?.limit, 10) || CHATS_PAGE_SIZE;
    const query = typeof payload?.query === 'string' ? payload.query : '';

    const page = getChatsPage(offset, limit, query);
    socket.emit('chats:more', page);
    if (typeof ack === 'function') {
      ack(page);
    }
  });

  socket.on('chats:search', (payload, ack) => {
    const query =
      typeof payload === 'string'
        ? payload
        : typeof payload?.query === 'string'
          ? payload.query
          : '';
    const limit = Math.min(20, Number.parseInt(payload?.limit, 10) || 20);
    const result = searchChats(query, limit);

    socket.emit('chats:search-results', result);
    if (typeof ack === 'function') {
      ack(result);
    }
  });

  socket.on('chat:select', async (payload) => {
    const rawChatId = typeof payload === 'string' ? payload : payload?.chatId;
    const chatId = canonicalizeChatId(rawChatId);
    if (!chatId) {
      socket.data.activeChatId = null;
      return;
    }

    socket.data.activeChatId = chatId;
    const { chat, hadUnread, readKeys } = markChatAsRead(chatId);

    if (readKeys.length > 0) {
      markMessagesReadSafely(readKeys);
    }

    const page = getChatMessagesPage(chatId, 0, MESSAGES_PAGE_SIZE, {
      includeRaw: true,
    });
    const textFirstMessages = serializeBatchTextFirst(page.chatId, page.messages);

    let syncing = false;
    if (textFirstMessages.length === 0) {
      const syncResult = await requestOnDemandChatHistory(page.chatId);
      syncing = syncResult.requested;
    }

    // 1) Emite al instante texto, metadatos, miniaturas y medios ya cacheados
    socket.emit('chat:history', {
      chatId: page.chatId,
      messages: textFirstMessages,
      totalMessages: page.totalMessages,
      hasMore: page.hasMore,
      syncing,
    });

    // 2) Hidrata multimedia faltante en segundo plano (sin bloquear la lectura)
    hydrateMediaInBackground(page.chatId, page.messages);

    if (chat && (hadUnread || readKeys.length > 0)) {
      emitChatsUpdate();
    }
  });

  socket.on('chat:sync-history', async (payload, ack) => {
    const rawChatId = typeof payload === 'string' ? payload : payload?.chatId;
    const chatId = canonicalizeChatId(rawChatId);

    const respond = (status) => {
      socket.emit('chat:sync-status', status);
      if (typeof ack === 'function') {
        ack(status);
      }
    };

    if (!chatId) {
      respond({
        chatId: rawChatId || null,
        requested: false,
        message: 'Chat inválido.',
      });
      return;
    }

    const page = getChatMessagesPage(chatId, 0, MESSAGES_PAGE_SIZE, {
      includeRaw: true,
    });
    if (page.messages.length > 0) {
      socket.emit('chat:history', {
        chatId: page.chatId,
        messages: serializeBatchTextFirst(page.chatId, page.messages),
        totalMessages: page.totalMessages,
        hasMore: page.hasMore,
        isLiveRefresh: true,
      });
      hydrateMediaInBackground(page.chatId, page.messages);
      respond({
        chatId: page.chatId,
        requested: false,
        message: 'Mensajes cargados desde memoria local.',
      });
      return;
    }

    const syncResult = await requestOnDemandChatHistory(chatId);
    respond({
      chatId,
      ...syncResult,
    });
  });

  socket.on('chat:load-more-messages', async (payload, ack) => {
    const rawChatId = typeof payload?.chatId === 'string' ? payload.chatId.trim() : '';
    const offset = Number.parseInt(payload?.offset, 10) || 0;
    const limit = Number.parseInt(payload?.limit, 10) || MESSAGES_PAGE_SIZE;

    const page = getChatMessagesPage(rawChatId, offset, limit, {
      includeRaw: true,
    });
    const response = {
      ...page,
      messages: serializeBatchTextFirst(page.chatId, page.messages),
    };

    socket.emit('chat:more-messages', response);
    if (typeof ack === 'function') {
      ack(response);
    }

    hydrateMediaInBackground(page.chatId, page.messages);
  });

  const handleOnDemandMediaRetry = async (payload, ack) => {
    const rawChatId = typeof payload?.chatId === 'string' ? payload.chatId.trim() : '';
    const messageId =
      typeof payload?.messageId === 'string' ? payload.messageId.trim() : '';
    const chatId = canonicalizeChatId(rawChatId);

    const reply = (result) => {
      socket.emit('message:media-updated', result);
      if (typeof ack === 'function') {
        ack(result);
      }
    };

    if (!chatId || !messageId) {
      reply({
        ok: false,
        chatId: rawChatId,
        messageId,
        mediaUrl: null,
        error: 'Se requiere chatId y messageId válidos.',
      });
      return;
    }

    const rawMessages = getChatMessages(chatId, { includeRaw: true });
    const targetMsg = rawMessages.find((msg) => msg.id === messageId);

    if (
      !targetMsg ||
      (targetMsg.type !== 'image' &&
        targetMsg.type !== 'audio' &&
        targetMsg.type !== 'video')
    ) {
      reply({
        ok: false,
        chatId,
        messageId,
        type: targetMsg?.type || null,
        mediaUrl: null,
        error: 'Mensaje multimedia no encontrado en memoria.',
      });
      return;
    }

    const wasExpired = Boolean(targetMsg.mediaExpired);
    const resetMsg = resetMediaExpired(chatId, messageId) || targetMsg;

    const [hydrated] = await hydrateMediaBatch(chatId, [resetMsg], {
      forceRetry: true,
      refreshBeforeRetry: wasExpired,
    });

    const hasResolvedMedia = Boolean(hydrated?.mediaUrl && !hydrated?.isThumbnail);
    const hasAnyMedia = Boolean(hydrated?.mediaUrl);
    const mediaExpired = Boolean(hydrated?.mediaExpired);

    reply({
      ok: hasResolvedMedia || hasAnyMedia,
      chatId,
      messageId,
      type: hydrated?.type || targetMsg.type,
      mimetype: hydrated?.mimetype || targetMsg.mimetype || null,
      mediaUrl: hydrated?.mediaUrl || null,
      isThumbnail: Boolean(hydrated?.isThumbnail),
      mediaExpired,
      canRetry:
        hydrated?.canRetry !== undefined ? Boolean(hydrated.canRetry) : !mediaExpired,
    });
  };

  socket.on('media:retry', handleOnDemandMediaRetry);
  socket.on('media:download', handleOnDemandMediaRetry);

function resolveQuotedPayload(chatId, quotedMessageId) {
  if (!quotedMessageId || typeof quotedMessageId !== 'string') {
    return { sendOptions: undefined, quotedPreview: null };
  }
  const originalMsg = getMessageById(chatId, quotedMessageId.trim());
  if (!originalMsg) {
    return { sendOptions: undefined, quotedPreview: null };
  }

  const hasFullRaw = Boolean(
    originalMsg.rawMsg?.key?.id && originalMsg.rawMsg?.message
  );

  let quotedWAMessage;
  if (hasFullRaw) {
    quotedWAMessage = originalMsg.rawMsg;
  } else {
    const quotedKey = {
      remoteJid: chatId,
      id: originalMsg.id,
      fromMe: Boolean(originalMsg.fromMe),
    };
    if (chatId.endsWith('@g.us') && !originalMsg.fromMe && originalMsg.senderJid) {
      quotedKey.participant = originalMsg.senderJid;
    }
    const quotedContent =
      originalMsg.type === 'image'
        ? { imageMessage: { caption: originalMsg.text || '' } }
        : originalMsg.type === 'video'
          ? { videoMessage: { caption: originalMsg.text || '' } }
          : originalMsg.type === 'audio'
            ? { audioMessage: { ptt: true } }
            : { conversation: originalMsg.text || ' ' };
    quotedWAMessage = { key: quotedKey, message: quotedContent };
  }

  console.log(
    `[REPLY] chat=${chatId} quotedId=${originalMsg.id} hasRaw=${hasFullRaw}`
  );

  const sendOptions = { quoted: quotedWAMessage };

  const typeLabels = {
    image: '📷 Imagen',
    video: '🎥 Video',
    audio: originalMsg.ptt ? '🎤 Nota de voz' : '🎵 Audio',
    sticker: '✨ Sticker',
    document: '📄 Documento',
  };
  const previewText =
    typeof originalMsg.text === 'string' && originalMsg.text.trim()
      ? originalMsg.text.trim()
      : typeLabels[originalMsg.type] || '💬 Mensaje';

  const senderJid = originalMsg.fromMe
    ? normalizeJid(activeSocket?.user?.id || '')
    : originalMsg.senderJid || (!chatId.endsWith('@g.us') ? chatId : '');

  return {
    sendOptions,
    quotedPreview: {
      id: originalMsg.id,
      senderJid,
      type: originalMsg.type || 'text',
      text: previewText,
    },
  };
}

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
      const { sendOptions, quotedPreview } = resolveQuotedPayload(
        chatId,
        payload?.quotedMessageId
      );
      const sentMsg = await activeSocket.sendMessage(
        chatId,
        { text },
        sendOptions
      );
      if (sentMsg?.key?.id) {
        saveRawMessage(chatId, sentMsg.key.id, sentMsg.message || { conversation: text });
      }
      const saved = addMessage(chatId, {
        id: sentMsg?.key?.id,
        fromMe: true,
        text,
        ...(quotedPreview ? { quoted: quotedPreview } : {}),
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
      console.log('[SEND ACK]', {
        id: sentMsg?.key?.id,
        clientTempId,
        hasAckFn: typeof ack === 'function',
      });
      respond(confirmation);

      if (saved.added || saved.updated) {
        io.emit('message:new', {
          chatId,
          message: saved.message,
          chat: saved.chat,
          clientTempId,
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
      const { sendOptions, quotedPreview } = resolveQuotedPayload(
        chatId,
        payload?.quotedMessageId
      );
      const sentMsg = await activeSocket.sendMessage(
        chatId,
        {
          image: parsed.buffer,
          mimetype: parsed.mimetype,
          caption,
        },
        sendOptions
      );

      if (sentMsg?.key?.id) {
        saveRawMessage(
          chatId,
          sentMsg.key.id,
          sentMsg.message || { conversation: caption || '📷 Imagen' }
        );
      }

      const mediaUrlLight = (sentMsg?.key?.id
        ? saveMediaToCache(sentMsg.key.id, parsed.buffer, parsed.mimetype)
        : null) || parsed.mediaUrl;

      const saved = addMessage(chatId, {
        id: sentMsg?.key?.id,
        fromMe: true,
        type: 'image',
        text: caption,
        mediaUrl: mediaUrlLight,
        mimetype: parsed.mimetype,
        ...(quotedPreview ? { quoted: quotedPreview } : {}),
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
      console.log('[SEND ACK]', {
        id: sentMsg?.key?.id,
        clientTempId,
        hasAckFn: typeof ack === 'function',
      });
      respond(confirmation);

      if (saved.added || saved.updated) {
        io.emit('message:new', {
          chatId,
          message: saved.message,
          chat: saved.chat,
          clientTempId,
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

  socket.on('message:send-audio', async (payload, ack) => {
    const chatId = typeof payload?.chatId === 'string' ? payload.chatId.trim() : '';
    const seconds = Math.max(1, Math.round(Number(payload?.seconds) || 1));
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
      const reason = 'Se requiere chatId válido para enviar la nota de voz.';
      console.error(`[AUDIO ERROR] chat=${chatId || '(vacío)'} motivo=${reason}`);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: reason,
      });
      return;
    }

    if (!activeSocket || !sessionState.connected) {
      const reason = 'WhatsApp no está conectado actualmente.';
      console.error(`[AUDIO ERROR] chat=${chatId} motivo=${reason}`);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: reason,
      });
      return;
    }

    const parsed = parseIncomingAudioPayload(payload?.base64Data, payload?.mimetype);
    if (!parsed) {
      const reason = 'Audio inválido o supera el tamaño máximo permitido (16 MB).';
      console.error(`[AUDIO ERROR] chat=${chatId} motivo=${reason}`);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: reason,
      });
      return;
    }

    console.log(
      `[AUDIO SEND] chat=${chatId} bytes=${parsed.buffer.length} mime=${parsed.mimetype}`
    );

    try {
      const { sendOptions, quotedPreview } = resolveQuotedPayload(
        chatId,
        payload?.quotedMessageId
      );
      const oggBuffer = await convertAudioToOggOpus(parsed.buffer);
      const oggMimetype = 'audio/ogg; codecs=opus';

      const sentMsg = await activeSocket.sendMessage(
        chatId,
        {
          audio: oggBuffer,
          mimetype: oggMimetype,
          ptt: true,
          seconds: Math.max(1, Math.round(seconds || 1)),
        },
        sendOptions
      );

      const realMessageId =
        sentMsg?.key?.id ||
        `local-audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      if (sentMsg?.key?.id) {
        saveRawMessage(
          chatId,
          sentMsg.key.id,
          sentMsg.message || {
            audioMessage: {
              mimetype: oggMimetype,
              seconds,
              ptt: true,
            },
          }
        );
      }

      const audioUrlLight =
        saveMediaToCache(realMessageId, oggBuffer, oggMimetype) ||
        `data:${oggMimetype};base64,${oggBuffer.toString('base64')}`;

      const saved = addMessage(chatId, {
        id: realMessageId,
        fromMe: true,
        type: 'audio',
        text: '',
        mediaUrl: audioUrlLight,
        mimetype: oggMimetype,
        seconds,
        ptt: true,
        ...(quotedPreview ? { quoted: quotedPreview } : {}),
        timestamp: sentMsg?.messageTimestamp ?? Date.now(),
        status: 'sent',
      });

      const resolvedId = saved.message?.id || realMessageId;
      console.log(`[AUDIO OK] id=${resolvedId} chat=${chatId}`);

      const confirmation = {
        ok: true,
        clientTempId,
        chatId,
        messageId: resolvedId,
        status: 'sent',
        message: saved.message,
        chat: saved.chat,
      };
      console.log('[SEND ACK]', {
        id: sentMsg?.key?.id,
        clientTempId,
        hasAckFn: typeof ack === 'function',
      });
      respond(confirmation);

      if (saved.added || saved.updated) {
        io.emit('message:new', {
          chatId,
          message: saved.message,
          chat: saved.chat,
          clientTempId,
        });
      }
      emitChatsUpdate();
    } catch (error) {
      const reason = error?.message || 'No se pudo enviar la nota de voz.';
      console.error(`[AUDIO ERROR] chat=${chatId} motivo=${reason}`);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: reason,
      });
    }
  });

  socket.on('message:send-video', async (payload, ack) => {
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
        error: 'Se requiere chatId válido para enviar el video.',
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

    const parsed = parseIncomingVideoPayload(payload?.base64Data, payload?.mimetype);
    if (!parsed) {
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: 'Video inválido o supera el tamaño máximo permitido (50 MB).',
      });
      return;
    }

    try {
      const { sendOptions, quotedPreview } = resolveQuotedPayload(
        chatId,
        payload?.quotedMessageId
      );
      const sentMsg = await activeSocket.sendMessage(
        chatId,
        {
          video: parsed.buffer,
          mimetype: parsed.mimetype || 'video/mp4',
          caption: caption || '',
        },
        sendOptions
      );

      const localMessageId =
        sentMsg?.key?.id || `local-video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      if (sentMsg?.key?.id) {
        saveRawMessage(
          chatId,
          sentMsg.key.id,
          sentMsg.message || {
            videoMessage: {
              mimetype: parsed.mimetype,
              caption,
            },
          }
        );
      }

      const videoUrlLight = persistMediaBuffer(
        localMessageId,
        parsed.buffer,
        parsed.mimetype
      );

      const saved = addMessage(chatId, {
        id: localMessageId,
        fromMe: true,
        type: 'video',
        text: caption,
        mediaUrl: videoUrlLight,
        mimetype: parsed.mimetype,
        ...(quotedPreview ? { quoted: quotedPreview } : {}),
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
      console.log('[SEND ACK]', {
        id: sentMsg?.key?.id,
        clientTempId,
        hasAckFn: typeof ack === 'function',
      });
      respond(confirmation);

      if (saved.added || saved.updated) {
        io.emit('message:new', {
          chatId,
          message: saved.message,
          chat: saved.chat,
          clientTempId,
        });
      }
      emitChatsUpdate();
    } catch (error) {
      console.error('[WhatsApp] Error al enviar video:', error.message);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: error.message || 'No se pudo enviar el video.',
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
        teardownSocket(previousSocket);
      }

      clearStore();
      clearClientActiveChats();
      clearAuthState();
      deleteSessionCache();
      clearMediaCache();
      ensureMediaCacheDir();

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

const RECONNECT_BACKOFF_STEPS_MS = [2000, 5000, 10000];

function getNextReconnectDelayMs(attempt) {
  const index = Math.min(Math.max(attempt, 0), RECONNECT_BACKOFF_STEPS_MS.length - 1);
  return RECONNECT_BACKOFF_STEPS_MS[index];
}

/**
 * Cierra de forma segura un socket de Baileys: elimina listeners y cierra el WebSocket sin cerrar sesión.
 */
function teardownSocket(sock) {
  if (!sock) {
    return;
  }
  try {
    sock.ev?.removeAllListeners?.();
  } catch {
    // Ignorar errores al limpiar listeners
  }
  try {
    sock.ws?.removeAllListeners?.('error');
    sock.ws?.on?.('error', () => {});
  } catch {
    // Ignorar errores al blindar el WebSocket
  }
  try {
    sock.end?.(undefined);
  } catch {
    // Ignorar si el socket ya estaba cerrado
  }
  try {
    sock.ws?.close?.();
  } catch {
    // Ignorar errores al cerrar WebSocket residual
  }
}

function scheduleReconnect(reasonCode = null) {
  if (isShuttingDown || isLoggingOut || reconnectTimer || isConnecting) {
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
  // Instancia única: nunca permitir dos conexiones de Baileys simultáneas
  if (isConnecting || isShuttingDown) {
    return;
  }
  isConnecting = true;

  try {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    if (activeSocket) {
      const previous = activeSocket;
      activeSocket = null;
      teardownSocket(previous);
    }

    if (sessionState.connectionState !== 'reconnecting') {
      emitConnectionState('connecting');
    }

    await connectWhatsAppSocket();
  } finally {
    isConnecting = false;
  }
}

async function connectWhatsAppSocket() {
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
    // Nota: Browsers.windows('Chrome') evita el rechazo 428 de WebSubPlatform.WIN32 manteniendo syncFullHistory
    browser: Browsers.windows('Chrome'),
    syncFullHistory: true,
    shouldSyncHistoryMessage: () => true,
    getMessage: async (key) => getRawMessage(key?.remoteJid, key?.id),
    logger: baileysLogger,
  });

  activeSocket = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on(
    'messaging-history.set',
    async ({ chats = [], contacts = [], messages = [], isLatest, syncType }) => {
      if (sock !== activeSocket) {
        return;
      }

      console.log(
        `[SYNC] Lote recibido -> chats: ${chats.length}, contacts: ${contacts.length}, messages: ${messages.length}, syncType: ${syncType ?? 'desconocido'}, isLatest: ${Boolean(isLatest)}`
      );

      // Acumulativo: nunca sobrescribe chats, contactos de agenda o mensajes de lotes previos
      upsertContacts(normalizeIncomingContactBatch(contacts));

      const normalizedChats = chats.map((chat) => ({
        ...chat,
        timestamp: normalizeTimestamp(
          chat?.conversationTimestamp ?? chat?.timestamp,
          { fallbackNow: false }
        ),
      }));
      upsertChats(normalizedChats);
      refreshAllChatNames();
      flushSessionCacheSync();

      // Extrae también mensajes embebidos dentro de cada objeto chat si vienen en el lote
      const embeddedMessages = [];
      for (const chat of chats) {
        if (Array.isArray(chat?.messages)) {
          for (const entry of chat.messages) {
            if (entry?.message) {
              embeddedMessages.push(entry.message);
              if (entry.message.key) {
                saveChatHistoryAnchor(
                  chat.id,
                  entry.message.key,
                  entry.message.messageTimestamp
                );
              }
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
        downloadImages: false,
      });

      emitChatsInit();
      emitChatsUpdate();
      await emitOpenChatHistories();
    }
  );

  sock.ev.on('chats.upsert', (chats = []) => {
    if (sock !== activeSocket) {
      return;
    }

    console.log(`[SYNC] chats.upsert -> chats: ${chats.length}`);
    upsertChats(
      chats.map((chat) => ({
        ...chat,
        timestamp: normalizeTimestamp(
          chat?.conversationTimestamp ?? chat?.timestamp,
          { fallbackNow: false }
        ),
      }))
    );
    emitChatsUpdate();
  });

  sock.ev.on('chats.update', (updates = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertChats(
      updates.map((chat) => ({
        ...chat,
        timestamp: normalizeTimestamp(
          chat?.conversationTimestamp ?? chat?.timestamp,
          { fallbackNow: false }
        ),
      }))
    );
    emitChatsUpdate();
  });

  function handleContactSync(contacts = []) {
    upsertContacts(normalizeIncomingContactBatch(contacts));
    refreshAllChatNames();
    flushSessionCacheSync();
    emitChatsUpdate();
  }

  sock.ev.on('contacts.upsert', (contacts = []) => {
    if (sock !== activeSocket) {
      return;
    }
    handleContactSync(contacts);
  });

  sock.ev.on('contacts.update', (contacts = []) => {
    if (sock !== activeSocket) {
      return;
    }
    handleContactSync(contacts);
  });

  sock.ev.on('messages.upsert', async ({ messages = [], type }) => {
    if (sock !== activeSocket) {
      return;
    }

    console.log(
      `[SYNC] messages.upsert -> type: ${type}, messages: ${messages.length}`
    );

    if (type !== 'notify' && type !== 'append') {
      return;
    }

    const { hasChanges, touchedChatIds } = await handleIncomingWAMessages(messages, {
      emitRealtime: true,
      incrementUnread: type === 'notify',
      downloadImages: type === 'notify',
    });

    if (hasChanges && touchedChatIds.size > 0) {
      await emitOpenChatHistories(touchedChatIds);
    }
  });

  sock.ev.on('messages.update', (updates = []) => {
    if (sock !== activeSocket) {
      return;
    }

    for (const item of updates) {
      const chatId = canonicalizeChatId(item?.key?.remoteJid);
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
      setOwnIdentity(sock.user?.id || '', sock.user?.lid || '');
      console.log('[WhatsApp] Conexión abierta y autenticada correctamente.');
      emitConnectionState('open');
      io.emit('status', { connected: true });
      emitChatsInit();

      // Al reconectar (ej. tras suspensión de la laptop), rehidrata miniaturas pendientes en chats abiertos
      rehydratePendingMediaForOpenChats().catch(() => {
        // Ignorar errores no críticos durante rehidratación tras reconexión
      });

      // Sincroniza nombres reales de grupos participantes y cruza participantes (@lid <-> phoneNumber)
      sock
        .groupFetchAllParticipating()
        .then((groups) => {
          if (sock !== activeSocket || !groups) {
            return;
          }
          const groupList = Object.values(groups);
          const groupEntries = groupList.map((group) => ({
            id: group.id,
            subject: group.subject,
            name: group.subject,
          }));

          const groupParticipants = [];
          for (const group of groupList) {
            if (!Array.isArray(group?.participants)) {
              continue;
            }
            for (const p of group.participants) {
              if (p && (p.id || p.lid || p.phoneNumber)) {
                groupParticipants.push({
                  id: p.id,
                  lid: p.lid,
                  phoneNumber: p.phoneNumber,
                  name: p.name,
                  notify: p.notify,
                  verifiedName: p.verifiedName,
                });
              }
            }
          }

          if (groupParticipants.length > 0) {
            upsertContacts(normalizeIncomingContactBatch(groupParticipants));
            refreshAllChatNames();
          }

          if (groupEntries.length > 0) {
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

      // Libera este socket para que jamás convivan dos instancias de Baileys
      if (sock === activeSocket) {
        activeSocket = null;
      }
      teardownSocket(sock);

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
        deleteSessionCache();
        clearMediaCache();
        ensureMediaCacheDir();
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
        // Solo tras un 401 real se reinicia el flujo para mostrar un QR nuevo
        scheduleReconnect(statusCode);
      } else {
        const isRecoverable =
          statusCode === DisconnectReason.connectionLost ||
          statusCode === DisconnectReason.restartRequired ||
          statusCode === DisconnectReason.connectionClosed ||
          statusCode === DisconnectReason.timedOut;

        console.warn(
          `[WhatsApp] Conexión cerrada (código: ${statusCode ?? 'desconocido'}${
            isRecoverable ? ', recuperable' : ''
          }). Conservando auth_info_baileys/ y reconectando...`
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
  flushSessionCacheSync();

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
  flushSessionCacheSync();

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

const restoredCache = loadSessionCache();
if (restoredCache.loaded) {
  console.log(
    `[CACHE] Restaurados ${restoredCache.chatsCount} chats, ${restoredCache.messagesCount} mensajes, ${restoredCache.namedContactsCount} contactos con nombre de agenda`
  );
}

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
