import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BufferJSON, jidNormalizedUser } from '@whiskeysockets/baileys';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MAX_MESSAGES_PER_CHAT = 200;
export const CHATS_PAGE_SIZE = 15;
export const MESSAGES_PAGE_SIZE = 30;
export const CACHE_MAX_MESSAGES_PER_CHAT = 50;
export const CACHE_SAVE_DEBOUNCE_MS = 5000;
export const MEDIA_RESCUE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const DEFAULT_CACHE_FILE = path.join(__dirname, 'session_cache.json');
export const MEDIA_CACHE_DIR = path.join(__dirname, 'media_cache');
export const MEDIA_CACHE_URL_PREFIX = '/media-cache/';

const ACK_RANK = {
  error: 0,
  pending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

function canAdvanceAck(currentStatus, nextStatus) {
  if (!nextStatus || !(nextStatus in ACK_RANK)) {
    return false;
  }
  if (!currentStatus || !(currentStatus in ACK_RANK)) {
    return true;
  }
  return ACK_RANK[nextStatus] > ACK_RANK[currentStatus];
}

const MEDIA_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/3gpp': '3gp',
  'video/x-matroska': 'mkv',
};

/**
 * Crea `media_cache/` si no existe y devuelve su ruta absoluta.
 */
export function ensureMediaCacheDir() {
  try {
    mkdirSync(MEDIA_CACHE_DIR, { recursive: true });
  } catch (error) {
    console.error('[MediaCache] No se pudo crear media_cache/:', error.message);
  }
  return MEDIA_CACHE_DIR;
}

function safeMediaFileStem(messageId) {
  return String(messageId || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 120);
}

function mediaExtensionForMime(mimetype) {
  const base = String(mimetype || '').split(';')[0].trim().toLowerCase();
  if (MEDIA_EXTENSIONS[base]) {
    return MEDIA_EXTENSIONS[base];
  }
  const sub = base.split('/')[1];
  return sub ? sub.replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin' : 'bin';
}

/**
 * Guarda un Buffer descargado en `media_cache/<id>.<ext>` (escritura atómica) y devuelve la URL ligera.
 */
export function saveMediaToCache(messageId, buffer, mimetype) {
  const stem = safeMediaFileStem(messageId);
  if (!stem || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    return null;
  }

  const fileName = `${stem}.${mediaExtensionForMime(mimetype)}`;
  const filePath = path.join(MEDIA_CACHE_DIR, fileName);
  const tmpPath = `${filePath}.tmp`;

  try {
    ensureMediaCacheDir();
    writeFileSync(tmpPath, buffer);
    renameSync(tmpPath, filePath);
    return `${MEDIA_CACHE_URL_PREFIX}${fileName}`;
  } catch (error) {
    console.error('[MediaCache] No se pudo guardar el archivo:', error.message);
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignorar errores de limpieza
    }
    return null;
  }
}

/**
 * Busca en disco un medio previamente descargado para el mensaje indicado.
 */
export function findCachedMediaUrl(messageId) {
  const stem = safeMediaFileStem(messageId);
  if (!stem) {
    return null;
  }
  try {
    if (!existsSync(MEDIA_CACHE_DIR)) {
      return null;
    }
    const match = readdirSync(MEDIA_CACHE_DIR).find(
      (name) =>
        !name.endsWith('.tmp') &&
        name.slice(0, name.lastIndexOf('.')) === stem
    );
    return match ? `${MEDIA_CACHE_URL_PREFIX}${match}` : null;
  } catch {
    return null;
  }
}

/**
 * Elimina por completo `media_cache/` (por ejemplo al cerrar sesión).
 */
export function clearMediaCache() {
  try {
    rmSync(MEDIA_CACHE_DIR, { recursive: true, force: true });
  } catch (error) {
    console.error('[MediaCache] No se pudo limpiar media_cache/:', error.message);
  }
}

/**
 * Escritura atómica: escribe en `<archivo>.tmp`, fuerza fsync y luego `renameSync` al destino final.
 */
function writeFileAtomicSync(filePath, content) {
  const tmpPath = `${filePath}.tmp`;
  const fd = openSync(tmpPath, 'w');
  try {
    writeSync(fd, content, 0, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
}

const chatsMap = new Map();
const messagesMap = new Map();
const rawMessagesMap = new Map();
const contactsMap = new Map();
const unreadKeysMap = new Map();
const jidAliasMap = new Map();
const chatAnchorsMap = new Map();

let cacheSaveTimer = null;
let cacheDirty = false;
let cacheLoading = false;
let activeCacheFile = DEFAULT_CACHE_FILE;
let ownJid = '';
let ownLid = '';

export function setOwnIdentity(jid = '', lid = '') {
  ownJid = normalizeJid(jid || '');
  ownLid = normalizeJid(lid || '');
}

export function isOwnJid(rawJid) {
  const normalized = normalizeJid(rawJid || '');
  if (!normalized) {
    return false;
  }
  if (ownJid && normalized === ownJid) {
    return true;
  }
  if (ownLid && normalized === ownLid) {
    return true;
  }
  const canonical = canonicalizeChatId(normalized);
  return Boolean(ownJid && canonical && canonical === ownJid);
}

/**
 * Normaliza timestamps de Baileys (number, BigInt o protobuf Long) a milisegundos epoch.
 * Si no existe un timestamp válido, devuelve 0 (salvo que fallbackNow sea true).
 */
export function normalizeTimestamp(rawTimestamp, { fallbackNow = false } = {}) {
  if (rawTimestamp == null) {
    return fallbackNow ? Date.now() : 0;
  }

  let value = rawTimestamp;
  if (typeof value === 'object') {
    if (typeof value.toNumber === 'function') {
      value = value.toNumber();
    } else if (value.low !== undefined) {
      value = value.low;
    }
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return fallbackNow ? Date.now() : 0;
  }

  // Baileys suele entregar epoch en segundos; normalizamos a milisegundos.
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

/**
 * Desenvuelve contenedores comunes de Baileys (ephemeralMessage, viewOnceMessage, editedMessage, deviceSentMessage, etc.).
 */
export function unwrapWAMessageContent(waMessage) {
  let content = waMessage?.message ?? waMessage;
  let guard = 0;

  while (content && typeof content === 'object' && guard < 8) {
    if (content.ephemeralMessage?.message) {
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
    } else if (content.deviceSentMessage?.message) {
      content = content.deviceSentMessage.message;
    } else if (content.documentWithCaptionMessage?.message) {
      content = content.documentWithCaptionMessage.message;
    } else if (content.associatedChildMessage?.message) {
      content = content.associatedChildMessage.message;
    } else {
      break;
    }
    guard += 1;
  }

  return content && typeof content === 'object' ? content : null;
}

/**
 * Extrae texto plano de mensajes Baileys (conversation o extendedTextMessage).
 */
export function extractTextFromWAMessage(waMessage) {
  const content = unwrapWAMessageContent(waMessage);
  if (!content) {
    return null;
  }

  if (typeof content.conversation === 'string') {
    return content.conversation;
  }

  if (typeof content.extendedTextMessage?.text === 'string') {
    return content.extendedTextMessage.text;
  }

  return null;
}

/**
 * Detecta y extrae metadatos de un mensaje de imagen (imageMessage), incluyendo caption opcional.
 */
export function extractImageFromWAMessage(waMessage) {
  const content = unwrapWAMessageContent(waMessage);
  const imageMessage = content?.imageMessage;
  if (!imageMessage) {
    return null;
  }

  const mimetype =
    typeof imageMessage.mimetype === 'string' &&
    imageMessage.mimetype.startsWith('image/')
      ? imageMessage.mimetype
      : 'image/jpeg';

  const caption =
    typeof imageMessage.caption === 'string' ? imageMessage.caption : '';

  let thumbnailUrl = null;
  if (imageMessage.jpegThumbnail) {
    try {
      const thumbBuf = Buffer.isBuffer(imageMessage.jpegThumbnail)
        ? imageMessage.jpegThumbnail
        : typeof imageMessage.jpegThumbnail === 'string'
          ? Buffer.from(imageMessage.jpegThumbnail, 'base64')
          : Buffer.from(imageMessage.jpegThumbnail);
      if (thumbBuf.length > 0) {
        thumbnailUrl = `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;
      }
    } catch {
      thumbnailUrl = null;
    }
  }

  return {
    imageMessage,
    caption,
    mimetype,
    thumbnailUrl,
  };
}

/**
 * Traduce códigos numéricos de estado de Baileys a etiquetas limpias para el cliente.
 */
export function mapWAStatusToAck(waStatus) {
  if (typeof waStatus === 'string') {
    return waStatus;
  }
  switch (waStatus) {
    case 0:
      return 'error';
    case 1:
      return 'pending';
    case 2:
      return 'sent';
    case 3:
      return 'delivered';
    case 4:
    case 5:
      return 'read';
    default:
      return null;
  }
}

function isSupportedChatId(chatId) {
  return (
    typeof chatId === 'string' &&
    chatId.trim().length > 0 &&
    chatId.trim() !== 'status@broadcast'
  );
}

/**
 * Normaliza un JID de WhatsApp eliminando el sufijo de dispositivo (`:device`) con `jidNormalizedUser`.
 */
export function normalizeJid(rawJid) {
  if (typeof rawJid !== 'string') {
    return '';
  }
  const trimmed = rawJid.trim();
  if (!trimmed || trimmed === 'status@broadcast') {
    return '';
  }

  try {
    const normalized = jidNormalizedUser(trimmed);
    if (normalized) {
      return normalized;
    }
  } catch {
    // Usar normalización manual si no corresponde a un dominio JID estándar
  }

  const atIndex = trimmed.indexOf('@');
  if (atIndex > 0) {
    const userPart = trimmed.slice(0, atIndex).split(':')[0];
    const domainPart = trimmed.slice(atIndex);
    return `${userPart}${domainPart}`;
  }

  return trimmed;
}

function normalizePhoneFieldToJid(rawPhone) {
  if (typeof rawPhone !== 'string') {
    return '';
  }
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.includes('@')) {
    return normalizeJid(trimmed);
  }
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 10 ? `${digits}@s.whatsapp.net` : '';
}

/**
 * Resuelve alias de JID (@lid -> @s.whatsapp.net) y normaliza dispositivo para unificar chats, contactos y mensajes.
 */
export function canonicalizeChatId(chatId) {
  if (!isSupportedChatId(chatId)) {
    return null;
  }

  let current = normalizeJid(chatId);
  if (!isSupportedChatId(current)) {
    return null;
  }

  let hops = 0;
  while (jidAliasMap.has(current) && hops < 4) {
    const next = normalizeJid(jidAliasMap.get(current));
    if (!next || next === current) {
      break;
    }
    current = next;
    hops += 1;
  }

  return current;
}

function jidPriority(jid) {
  if (jid.endsWith('@s.whatsapp.net')) return 3;
  if (jid.endsWith('@g.us')) return 2;
  if (jid.endsWith('@lid')) return 1;
  return 0;
}

function mergeChatEntries(aliasId, canonicalId) {
  if (aliasId === canonicalId) {
    return;
  }

  const aliasMessages = messagesMap.get(aliasId);
  if (aliasMessages && aliasMessages.length > 0) {
    let targetMessages = messagesMap.get(canonicalId);
    if (!targetMessages) {
      targetMessages = [];
      messagesMap.set(canonicalId, targetMessages);
    }

    const existingIds = new Set(targetMessages.map((m) => m.id));
    for (const msg of aliasMessages) {
      if (!existingIds.has(msg.id)) {
        targetMessages.push(msg);
        existingIds.add(msg.id);
      }
    }

    targetMessages.sort((a, b) => a.timestamp - b.timestamp);
    if (targetMessages.length > MAX_MESSAGES_PER_CHAT) {
      targetMessages.splice(0, targetMessages.length - MAX_MESSAGES_PER_CHAT);
    }
    messagesMap.delete(aliasId);
  }

  const aliasRawMap = rawMessagesMap.get(aliasId);
  if (aliasRawMap && aliasRawMap.size > 0) {
    let targetRawMap = rawMessagesMap.get(canonicalId);
    if (!targetRawMap) {
      targetRawMap = new Map();
      rawMessagesMap.set(canonicalId, targetRawMap);
    }
    for (const [msgId, rawMsg] of aliasRawMap.entries()) {
      if (!targetRawMap.has(msgId)) {
        targetRawMap.set(msgId, rawMsg);
      }
    }
    rawMessagesMap.delete(aliasId);
  }

  const aliasUnreadKeys = unreadKeysMap.get(aliasId);
  if (aliasUnreadKeys && aliasUnreadKeys.length > 0) {
    const targetKeys = unreadKeysMap.get(canonicalId) || [];
    const keyIds = new Set(targetKeys.map((k) => k.id));
    for (const key of aliasUnreadKeys) {
      if (!keyIds.has(key.id)) {
        targetKeys.push(key);
        keyIds.add(key.id);
      }
    }
    unreadKeysMap.set(canonicalId, targetKeys);
    unreadKeysMap.delete(aliasId);
  }

  const aliasContact = contactsMap.get(aliasId);
  if (aliasContact) {
    const existingContact = contactsMap.get(canonicalId);
    const mergedContact = mergeContactRecords(existingContact, {
      ...aliasContact,
      id: canonicalId,
      lid:
        aliasContact.lid ||
        existingContact?.lid ||
        (aliasId.endsWith('@lid') ? aliasId : null),
    });
    contactsMap.set(canonicalId, mergedContact);
    if (mergedContact.lid) {
      contactsMap.set(mergedContact.lid, mergedContact);
    }
  }

  const aliasAnchor = chatAnchorsMap.get(aliasId);
  if (aliasAnchor) {
    const existingAnchor = chatAnchorsMap.get(canonicalId);
    if (!existingAnchor || aliasAnchor.timestamp < existingAnchor.timestamp) {
      chatAnchorsMap.set(canonicalId, aliasAnchor);
    }
    chatAnchorsMap.delete(aliasId);
  }

  const aliasChat = chatsMap.get(aliasId);
  if (aliasChat) {
    const existingCanonical = chatsMap.get(canonicalId);
    const mergedMessages = messagesMap.get(canonicalId);
    const latestMsg =
      mergedMessages && mergedMessages.length > 0
        ? mergedMessages[mergedMessages.length - 1]
        : null;

    const bestTimestamp = Math.max(
      existingCanonical?.timestamp ?? 0,
      aliasChat.timestamp ?? 0,
      latestMsg?.timestamp ?? 0
    );

    const bestLastMessage =
      latestMsg
        ? formatMessagePreview(latestMsg)
        : (aliasChat.timestamp ?? 0) >= (existingCanonical?.timestamp ?? 0)
          ? aliasChat.lastMessage || existingCanonical?.lastMessage || ''
          : existingCanonical?.lastMessage || aliasChat.lastMessage || '';

    const bestSubject =
      existingCanonical?.subject || aliasChat.subject || undefined;

    chatsMap.set(canonicalId, {
      id: canonicalId,
      ...(bestSubject ? { subject: bestSubject } : {}),
      name: resolveChatName(canonicalId, {
        subject: bestSubject,
        name: existingCanonical?.name || aliasChat.name,
      }),
      lastMessage: bestLastMessage,
      timestamp: bestTimestamp,
      unreadCount: Math.max(
        existingCanonical?.unreadCount ?? 0,
        aliasChat.unreadCount ?? 0
      ),
    });

    chatsMap.delete(aliasId);
  }
}

/**
 * Registra un alias entre dos JIDs del mismo contacto (ej. @lid y @s.whatsapp.net) y fusiona datos previos.
 */
export function registerJidAlias(jidA, jidB) {
  if (!isSupportedChatId(jidA) || !isSupportedChatId(jidB) || jidA === jidB) {
    return null;
  }

  const resolvedA = canonicalizeChatId(jidA);
  const resolvedB = canonicalizeChatId(jidB);
  if (!resolvedA || !resolvedB || resolvedA === resolvedB) {
    return resolvedA;
  }

  const [canonical, alias] =
    jidPriority(resolvedA) >= jidPriority(resolvedB)
      ? [resolvedA, resolvedB]
      : [resolvedB, resolvedA];

  jidAliasMap.set(alias, canonical);
  mergeChatEntries(alias, canonical);
  scheduleCacheSave();
  return canonical;
}

function stripJidDomain(chatId) {
  if (typeof chatId !== 'string') {
    return '';
  }
  return chatId.split('@')[0].split(':')[0];
}

function formatCleanNumber(chatId) {
  if (typeof chatId !== 'string' || !chatId) {
    return '';
  }
  const raw = stripJidDomain(chatId);
  const digits = raw.replace(/\D/g, '');

  // México móvil WhatsApp: 521 + 10 dígitos -> +52 XXX XXX XXXX
  if (/^521\d{10}$/.test(digits)) {
    const local = digits.slice(3);
    return `+52 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }

  // México estándar: 52 + 10 dígitos -> +52 XXX XXX XXXX
  if (/^52\d{10}$/.test(digits)) {
    const local = digits.slice(2);
    return `+52 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }

  // Otros números internacionales en @s.whatsapp.net
  if (!chatId.endsWith('@lid') && /^\d{10,15}$/.test(digits)) {
    return `+${digits}`;
  }

  return raw || chatId;
}

function getAlternateMexicoJid(rawJid) {
  const normalized = normalizeJid(rawJid);
  if (!normalized || !normalized.endsWith('@s.whatsapp.net')) {
    return '';
  }
  const digits = stripJidDomain(normalized).replace(/\D/g, '');
  if (/^521\d{10}$/.test(digits)) {
    return `52${digits.slice(3)}@s.whatsapp.net`;
  }
  if (/^52\d{10}$/.test(digits)) {
    return `521${digits.slice(2)}@s.whatsapp.net`;
  }
  return '';
}

function isFallbackName(chatId, name) {
  if (!name || typeof name !== 'string') {
    return true;
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return true;
  }
  // Números enmascarados por WhatsApp (ej. "+52∙∙∙∙∙∙∙∙∙91") no son nombres de agenda
  if (/[•∙*]/.test(trimmed) && /^\+?[\d\s•∙*()-]+$/.test(trimmed)) {
    return true;
  }
  const raw = stripJidDomain(chatId);
  const formatted = formatCleanNumber(chatId);
  return trimmed === raw || trimmed === chatId || trimmed === formatted;
}

function cleanTextField(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mergeContactRecords(existing, incoming) {
  const base =
    existing && typeof existing === 'object'
      ? existing
      : {
          id: incoming?.id || null,
          lid: null,
          phoneNumber: null,
          name: null,
          verifiedName: null,
          notify: null,
        };

  const rawIncomingId = normalizeJid(incoming?.id || '');
  const baseId = normalizeJid(base.id || '');
  const incomingId =
    (baseId && !baseId.endsWith('@lid') ? baseId : '') ||
    (rawIncomingId && !rawIncomingId.endsWith('@lid') ? rawIncomingId : '') ||
    baseId ||
    rawIncomingId ||
    null;
  const incomingLid = normalizeJid(incoming?.lid || '') || base.lid || null;
  const incomingPhone =
    normalizePhoneFieldToJid(incoming?.phoneNumber || '') ||
    (incomingId && !String(incomingId).endsWith('@lid') && !String(incomingId).endsWith('@g.us')
      ? incomingId
      : null) ||
    base.phoneNumber ||
    null;

  // Regla estricta: nunca sobrescribir un contact.name (agenda) existente con undefined, vacío o notify/pushName
  const baseAddressName = cleanTextField(base.name);
  const preservedBaseName =
    baseAddressName && !isFallbackName(incomingId || '', baseAddressName)
      ? baseAddressName
      : null;
  const incomingAddressName = cleanTextField(incoming?.name);
  const nextName =
    incomingAddressName && !isFallbackName(incomingId || '', incomingAddressName)
      ? incomingAddressName
      : preservedBaseName;

  const incomingVerified = cleanTextField(incoming?.verifiedName);
  const nextVerifiedName = incomingVerified || base.verifiedName || null;

  const incomingNotify = cleanTextField(incoming?.notify);
  const nextNotify = incomingNotify || base.notify || null;

  return {
    id: incomingId,
    lid: incomingLid,
    phoneNumber: incomingPhone,
    name: nextName,
    verifiedName: nextVerifiedName,
    notify: nextNotify,
  };
}

function lookupContactExactOrAlias(jid) {
  if (!isSupportedChatId(jid)) {
    return null;
  }
  const direct = contactsMap.get(jid);
  if (direct) {
    return direct;
  }
  const canonical = canonicalizeChatId(jid);
  if (canonical && contactsMap.has(canonical)) {
    return contactsMap.get(canonical);
  }
  return null;
}

function getContactRecord(rawChatId) {
  const normalizedRaw = normalizeJid(rawChatId);
  if (!isSupportedChatId(normalizedRaw)) {
    return null;
  }

  const direct =
    lookupContactExactOrAlias(normalizedRaw) || contactsMap.get(rawChatId);
  if (direct) {
    return direct;
  }

  const canonical = canonicalizeChatId(normalizedRaw) || normalizedRaw;
  const mxAlt = getAlternateMexicoJid(canonical);
  if (mxAlt) {
    const mxContact = lookupContactExactOrAlias(mxAlt);
    if (mxContact) {
      return mxContact;
    }
  }

  return null;
}

/**
 * Jerarquía estricta de nombre a mostrar:
 * 1. Grupo (@g.us): chat.subject o chat.name
 * 2. contact.name (nombre guardado en agenda)
 * 3. contact.verifiedName (cuenta de empresa verificada)
 * 4. contact.notify / pushName (solo si no está guardado en agenda)
 * 5. Número formateado limpio (+52 624...)
 */
export function resolveChatName(rawChatId, chatOverride = null) {
  const chatId = canonicalizeChatId(rawChatId) || rawChatId;
  if (!chatId) {
    return '';
  }

  const existingChat = chatsMap.get(chatId);
  const contact = getContactRecord(chatId);

  // 1. Grupos (@g.us)
  if (chatId.endsWith('@g.us')) {
    const groupTitle =
      cleanTextField(chatOverride?.subject) ||
      cleanTextField(chatOverride?.name) ||
      cleanTextField(existingChat?.subject) ||
      cleanTextField(existingChat?.name) ||
      cleanTextField(contact?.name);
    if (groupTitle && !isFallbackName(chatId, groupTitle)) {
      return groupTitle;
    }
    return formatCleanNumber(chatId);
  }

  // 2. Nombre exacto en agenda (contact.name)
  if (contact?.name && !isFallbackName(chatId, contact.name)) {
    return contact.name;
  }

  // 3. Cuenta de empresa verificada (contact.verifiedName)
  if (contact?.verifiedName && !isFallbackName(chatId, contact.verifiedName)) {
    return contact.verifiedName;
  }

  // 4. notify / pushName (solo si no existe contact.name ni verifiedName)
  const notifyName =
    cleanTextField(contact?.notify) || cleanTextField(chatOverride?.notify);
  if (notifyName && !isFallbackName(chatId, notifyName)) {
    return notifyName;
  }

  // Si chatData trajo un nombre explícito no fallback (ej. de caché previo)
  const overrideName = cleanTextField(chatOverride?.name);
  if (overrideName && !isFallbackName(chatId, overrideName)) {
    return overrideName;
  }

  // 5. Número formateado limpio (+52 XXX XXX XXXX)
  return formatCleanNumber(chatId);
}

/**
 * Resuelve el nombre a mostrar para un participante/contacto (ej. remitente en grupos):
 * 1. contact.name (agenda)
 * 2. contact.verifiedName (empresa verificada)
 * 3. ~notify / ~fallbackPushName (si existe y no es fallback numérico)
 * 4. Número formateado (+52 XXX XXX XXXX / +...)
 * 5. ~ID últimos 6 dígitos si es @lid sin teléfono mapeado
 */
export function resolveContactName(rawSenderJid, fallbackPushName = '') {
  const senderJid = normalizeJid(rawSenderJid);
  const canonical = senderJid ? canonicalizeChatId(senderJid) || senderJid : '';
  const contact = canonical ? getContactRecord(canonical) : null;
  const resolvedJid =
    (contact?.id && !String(contact.id).endsWith('@lid')
      ? normalizeJid(contact.id)
      : '') ||
    canonical ||
    senderJid;

  if (contact?.name && !isFallbackName(resolvedJid, contact.name)) {
    return contact.name;
  }
  if (contact?.verifiedName && !isFallbackName(resolvedJid, contact.verifiedName)) {
    return contact.verifiedName;
  }

  const notifyOrPush =
    cleanTextField(contact?.notify) || cleanTextField(fallbackPushName);
  if (notifyOrPush && !isFallbackName(resolvedJid, notifyOrPush)) {
    return notifyOrPush.startsWith('~') ? notifyOrPush : `~${notifyOrPush}`;
  }

  if (resolvedJid && !resolvedJid.endsWith('@lid')) {
    const formatted = formatCleanNumber(resolvedJid);
    if (formatted) {
      return formatted;
    }
  }

  if (resolvedJid) {
    const rawLocal = stripJidDomain(resolvedJid);
    const suffix = rawLocal.slice(-6) || resolvedJid;
    return `~ID ${suffix}`;
  }

  return '';
}

/**
 * Re-resuelve el nombre de todos los chats cargados tras actualizar el diccionario de contactos.
 */
export function refreshAllChatNames() {
  let updated = 0;
  for (const [chatId, chat] of chatsMap.entries()) {
    const nextName = resolveChatName(chatId, {
      subject: chat.subject,
      name: chat.name,
    });
    if (nextName && nextName !== chat.name) {
      chat.name = nextName;
      updated += 1;
    }
  }
  return updated;
}

function sanitizeWAKey(rawKey) {
  if (!rawKey?.remoteJid || !rawKey?.id) {
    return null;
  }
  return {
    remoteJid: rawKey.remoteJid,
    id: rawKey.id,
    fromMe: Boolean(rawKey.fromMe),
    ...(rawKey.participant ? { participant: rawKey.participant } : {}),
    ...(rawKey.participantAlt ? { participantAlt: rawKey.participantAlt } : {}),
    ...(rawKey.participantPn ? { participantPn: rawKey.participantPn } : {}),
    ...(rawKey.remoteJidAlt ? { remoteJidAlt: rawKey.remoteJidAlt } : {}),
  };
}

function formatMessagePreview(message) {
  if (!message) {
    return '';
  }
  if (message.type === 'image') {
    const caption = typeof message.text === 'string' ? message.text.trim() : '';
    return caption ? `📷 ${caption}` : '📷 Imagen';
  }
  if (message.type === 'audio') {
    return message.ptt ? '🎤 Nota de voz' : '🎵 Audio';
  }
  if (message.type === 'video') {
    const caption = typeof message.text === 'string' ? message.text.trim() : '';
    return caption ? `🎥 ${caption}` : '🎥 Video';
  }
  return message.text || '';
}

function getLatestStoredMessage(chatId) {
  const list = messagesMap.get(chatId);
  if (!list || list.length === 0) {
    return null;
  }
  return list[list.length - 1];
}

/**
 * Registra o actualiza el diccionario de contactos indexado bajo todas sus llaves
 * normalizadas (`jidNormalizedUser(id)`, `lid`, `phoneNumber`), preservando siempre `contact.name` de agenda.
 */
export function upsertContacts(contacts = []) {
  const touchedChatIds = new Set();

  for (const contact of contacts) {
    if (!contact || typeof contact !== 'object') {
      continue;
    }

    const rawId = normalizeJid(contact.id);
    const rawPhone = normalizePhoneFieldToJid(contact.phoneNumber);
    const explicitLid = normalizeJid(contact.lid);
    const rawLid = explicitLid || (rawId.endsWith('@lid') ? rawId : '');

    const candidateIds = Array.from(
      new Set([rawId, rawPhone, rawLid].filter((id) => isSupportedChatId(id)))
    );
    if (candidateIds.length === 0) {
      continue;
    }

    if (candidateIds.length >= 2) {
      for (let i = 1; i < candidateIds.length; i += 1) {
        registerJidAlias(candidateIds[0], candidateIds[i]);
      }
    }

    const canonicalId =
      canonicalizeChatId(rawPhone || rawId || rawLid) || candidateIds[0];

    let existing = contactsMap.get(canonicalId) || null;
    if (!existing) {
      for (const candidate of candidateIds) {
        const hit =
          contactsMap.get(candidate) ||
          (getAlternateMexicoJid(candidate)
            ? contactsMap.get(getAlternateMexicoJid(candidate))
            : null);
        if (hit) {
          existing = hit;
          break;
        }
      }
    }

    const merged = mergeContactRecords(existing, {
      id: canonicalId,
      lid: rawLid || normalizeJid(existing?.lid) || null,
      phoneNumber: rawPhone || existing?.phoneNumber || null,
      name: contact.name,
      verifiedName: contact.verifiedName,
      notify: contact.notify,
    });

    const keysToLink = new Set([
      canonicalId,
      ...candidateIds,
      merged.id,
      merged.lid ? normalizeJid(merged.lid) : '',
      merged.phoneNumber ? normalizeJid(merged.phoneNumber) : '',
      existing?.id ? normalizeJid(existing.id) : '',
      existing?.lid ? normalizeJid(existing.lid) : '',
      existing?.phoneNumber ? normalizeJid(existing.phoneNumber) : '',
    ]);

    for (const keyId of keysToLink) {
      if (!isSupportedChatId(keyId)) {
        continue;
      }
      contactsMap.set(keyId, merged);
      const mxAlt = getAlternateMexicoJid(keyId);
      if (mxAlt) {
        const currentAlt = contactsMap.get(mxAlt);
        if (!currentAlt || currentAlt === existing) {
          contactsMap.set(mxAlt, merged);
        }
      }
    }

    const existingChat = chatsMap.get(canonicalId);
    if (existingChat) {
      const nextName = resolveChatName(canonicalId, {
        subject: existingChat.subject,
        name: existingChat.name,
      });
      if (nextName !== existingChat.name) {
        existingChat.name = nextName;
        touchedChatIds.add(canonicalId);
      }
    }
  }

  if (contacts.length > 0) {
    scheduleCacheSave();
  }

  return touchedChatIds.size;
}

/**
 * Extrae y unifica el JID del mensaje (registrando alias si existe remoteJidAlt).
 */
export function resolveMessageChatId(waMessage) {
  const key = waMessage?.key;
  if (!key) {
    return null;
  }

  const primary = key.remoteJid;
  const alt = key.remoteJidAlt;

  if (isSupportedChatId(primary) && isSupportedChatId(alt)) {
    return registerJidAlias(primary, alt);
  }

  return canonicalizeChatId(primary);
}

/**
 * Agrupa y ordena cronológicamente un lote histórico de mensajes, conservando hasta 200 por chat.
 */
export function selectRecentHistoryMessages(messages = [], limitPerChat = MAX_MESSAGES_PER_CHAT) {
  const grouped = new Map();

  for (const msg of messages) {
    const chatId = resolveMessageChatId(msg);
    if (!chatId || !msg?.message) {
      continue;
    }

    let bucket = grouped.get(chatId);
    if (!bucket) {
      bucket = [];
      grouped.set(chatId, bucket);
    }
    bucket.push(msg);
  }

  const ordered = [];
  for (const bucket of grouped.values()) {
    bucket.sort(
      (a, b) =>
        normalizeTimestamp(a.messageTimestamp, { fallbackNow: false }) -
        normalizeTimestamp(b.messageTimestamp, { fallbackNow: false })
    );
    const recentSlice =
      bucket.length > limitPerChat
        ? bucket.slice(bucket.length - limitPerChat)
        : bucket;
    ordered.push(...recentSlice);
  }

  ordered.sort(
    (a, b) =>
      normalizeTimestamp(a.messageTimestamp, { fallbackNow: false }) -
      normalizeTimestamp(b.messageTimestamp, { fallbackNow: false })
  );
  return ordered;
}

/**
 * Inserta o actualiza un chat activo en memoria calculando su timestamp real (conversationTimestamp vs último mensaje).
 */
export function upsertChat(chatData) {
  const id = canonicalizeChatId(chatData?.id);
  if (!id) {
    return null;
  }

  const existing = chatsMap.get(id);
  const latestStored = getLatestStoredMessage(id);
  const isGroup = id.endsWith('@g.us');

  const groupSubject = isGroup
    ? cleanTextField(chatData.subject) ||
      cleanTextField(chatData.name) ||
      cleanTextField(existing?.subject)
    : undefined;

  // Para chats individuales, si chatData trae name de agenda/contacto, actualizar diccionario sin pisar agenda
  if (!isGroup && (chatData.notify || (chatData.name && !isFallbackName(id, chatData.name)))) {
    const existingContact = getContactRecord(id);
    if (!existingContact?.name && chatData.notify) {
      upsertContacts([{ id, notify: chatData.notify }]);
    }
  }

  const incomingTimestamp = Math.max(
    normalizeTimestamp(chatData.timestamp, { fallbackNow: false }),
    normalizeTimestamp(chatData.conversationTimestamp, { fallbackNow: false }),
    normalizeTimestamp(chatData.lastMsgTimestamp, { fallbackNow: false })
  );

  const bestTimestamp = Math.max(
    existing?.timestamp ?? 0,
    incomingTimestamp,
    latestStored?.timestamp ?? 0
  );

  const unreadCount =
    typeof chatData.unreadCount === 'number' && chatData.unreadCount >= 0
      ? chatData.unreadCount
      : existing?.unreadCount ?? 0;

  const updated = {
    id,
    ...(groupSubject ? { subject: groupSubject } : {}),
    name: resolveChatName(id, {
      subject: groupSubject,
      name: isGroup ? groupSubject || chatData.name : chatData.name || existing?.name,
      notify: chatData.notify,
    }),
    lastMessage:
      typeof chatData.lastMessage === 'string' && chatData.lastMessage.length > 0
        ? chatData.lastMessage
        : existing?.lastMessage || formatMessagePreview(latestStored) || '',
    timestamp: bestTimestamp,
    unreadCount,
  };

  chatsMap.set(id, updated);
  scheduleCacheSave();
  return { ...updated };
}

/**
 * Inserta o actualiza un lote de chats en memoria.
 */
export function upsertChats(chats = []) {
  const results = [];
  for (const chat of chats) {
    const saved = upsertChat(chat);
    if (saved) {
      results.push(saved);
    }
  }
  return results;
}

function extractParticipantFromRaw(rawMsg) {
  if (!rawMsg || typeof rawMsg !== 'object') {
    return { senderJid: '', senderLid: '' };
  }
  const candidates = [
    rawMsg.key?.participantPn,
    rawMsg.key?.participantAlt,
    rawMsg.key?.participant,
    rawMsg.participant,
  ]
    .map((v) => normalizeJid(v))
    .filter(Boolean);

  const phoneJid = candidates.find((jid) => jid.endsWith('@s.whatsapp.net')) || '';
  const lidJid = candidates.find((jid) => jid.endsWith('@lid')) || '';
  return {
    senderJid: phoneJid || candidates[0] || '',
    senderLid: lidJid,
  };
}

/**
 * Elimina la referencia pesada rawMsg antes de serializar mensajes hacia Socket.io
 * e incluye explícitamente `senderJid` y `senderName` resuelto dinámicamente en grupos.
 */
export function sanitizeMessageForClient(message, rawChatId = null) {
  if (!message) {
    return null;
  }
  const { rawMsg, ...publicMessage } = message;
  const chatId = rawChatId ? canonicalizeChatId(rawChatId) || rawChatId : null;
  const rawRemote = normalizeJid(rawMsg?.key?.remoteJid || '');
  const isGroup = Boolean(
    chatId
      ? String(chatId).endsWith('@g.us')
      : rawRemote
        ? rawRemote.endsWith('@g.us')
        : publicMessage.senderJid || publicMessage.senderLid
  );

  if (
    !publicMessage.fromMe &&
    (isGroup || publicMessage.senderJid || publicMessage.senderLid || publicMessage.pushName)
  ) {
    const rawParticipants = extractParticipantFromRaw(rawMsg);
    const baseJid =
      normalizeJid(publicMessage.senderJid || '') || rawParticipants.senderJid;
    const baseLid =
      normalizeJid(publicMessage.senderLid || '') || rawParticipants.senderLid;
    const canonicalSender =
      canonicalizeChatId(baseJid || baseLid) || baseJid || baseLid;

    if (canonicalSender) {
      publicMessage.senderJid = canonicalSender;
    }
    if (baseLid) {
      publicMessage.senderLid = baseLid;
    }

    const resolvedName = resolveContactName(
      publicMessage.senderJid || publicMessage.senderLid || '',
      publicMessage.pushName || ''
    );

    if (resolvedName) {
      publicMessage.senderName = resolvedName;
    } else if (isGroup) {
      publicMessage.senderName = 'Participante';
    }
  }

  if (publicMessage.quoted && typeof publicMessage.quoted === 'object') {
    const qSenderJid = normalizeJid(publicMessage.quoted.senderJid || '');
    const resolvedQuotedSenderName = qSenderJid
      ? isOwnJid(qSenderJid)
        ? 'Tú'
        : resolveContactName(qSenderJid)
      : '';
    publicMessage.quoted = {
      id: String(publicMessage.quoted.id || ''),
      senderJid: qSenderJid,
      senderName: resolvedQuotedSenderName || 'Participante',
      type: publicMessage.quoted.type || 'text',
      text: typeof publicMessage.quoted.text === 'string' ? publicMessage.quoted.text : '',
    };
  }

  return publicMessage;
}

/**
 * Agrega un mensaje normalizado (texto, imagen o audio, con soporte de carga diferida via rawMsg)
 * al historial del chat (máximo 200 recientes) y reordena la actividad.
 */
export function addMessage(rawChatId, messageData, options = {}) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId) {
    return { added: false, message: null, chat: null };
  }

  const type =
    messageData?.type === 'image'
      ? 'image'
      : messageData?.type === 'audio'
        ? 'audio'
        : messageData?.type === 'video'
          ? 'video'
          : 'text';
  const isMedia = type === 'image' || type === 'audio' || type === 'video';
  const text = typeof messageData?.text === 'string' ? messageData.text : '';
  const mediaUrl =
    isMedia && typeof messageData?.mediaUrl === 'string'
      ? messageData.mediaUrl
      : null;
  const thumbnailUrl =
    type === 'video' &&
    typeof messageData?.thumbnailUrl === 'string' &&
    messageData.thumbnailUrl
      ? messageData.thumbnailUrl
      : null;
  const mimetype =
    isMedia && typeof messageData?.mimetype === 'string'
      ? messageData.mimetype
      : type === 'image'
        ? 'image/jpeg'
        : type === 'audio'
          ? 'audio/ogg; codecs=opus'
          : type === 'video'
            ? 'video/mp4'
            : null;
  const seconds =
    type === 'audio' || type === 'video'
      ? Math.max(0, Math.round(Number(messageData?.seconds) || 0))
      : 0;
  const ptt = type === 'audio' ? Boolean(messageData?.ptt) : false;
  const gifPlayback =
    type === 'video' ? Boolean(messageData?.gifPlayback) : false;
  const rawMsg =
    isMedia && messageData?.rawMsg ? messageData.rawMsg : null;
  const isThumbnail =
    type === 'image' ? Boolean(messageData?.isThumbnail && mediaUrl) : false;
  const mediaExpired = isMedia ? Boolean(messageData?.mediaExpired) : false;

  if (type === 'text' && !text) {
    return { added: false, message: null, chat: null };
  }
  if (isMedia && !mediaUrl && !rawMsg && !mediaExpired && !thumbnailUrl) {
    return { added: false, message: null, chat: null };
  }

  const fromMe = Boolean(messageData.fromMe);
  const resolvedStatus =
    messageData.status || (fromMe ? 'sent' : undefined);
  const isGroup = chatId.endsWith('@g.us');
  const rawParticipants = extractParticipantFromRaw(rawMsg);
  const rawSenderLid =
    isGroup && !fromMe
      ? normalizeJid(
          messageData?.senderLid ||
            (normalizeJid(options?.waKey?.participant || '').endsWith('@lid')
              ? options?.waKey?.participant
              : '') ||
            rawParticipants.senderLid
        )
      : '';
  const rawSenderJid =
    isGroup && !fromMe
      ? normalizeJid(
          messageData?.senderJid ||
            options?.waKey?.participantPn ||
            options?.waKey?.participantAlt ||
            options?.waKey?.participant ||
            rawParticipants.senderJid
        )
      : '';

  if (
    isGroup &&
    !fromMe &&
    rawSenderLid &&
    rawSenderJid &&
    rawSenderLid !== rawSenderJid &&
    rawSenderJid.endsWith('@s.whatsapp.net')
  ) {
    registerJidAlias(rawSenderLid, rawSenderJid);
  }

  const senderJid =
    isGroup && !fromMe
      ? canonicalizeChatId(rawSenderJid || rawSenderLid) || rawSenderJid || rawSenderLid
      : '';
  const senderLid =
    isGroup && !fromMe && rawSenderLid ? rawSenderLid : '';
  const senderPushName =
    isGroup && !fromMe
      ? cleanTextField(messageData?.pushName ?? options?.pushName) || ''
      : '';

  const normalizedQuoted =
    messageData?.quoted &&
    typeof messageData.quoted === 'object' &&
    messageData.quoted.id
      ? {
          id: String(messageData.quoted.id),
          senderJid: normalizeJid(messageData.quoted.senderJid || ''),
          type: messageData.quoted.type || 'text',
          text:
            typeof messageData.quoted.text === 'string'
              ? messageData.quoted.text
              : '',
        }
      : null;

  const normalizedMessage = {
    id:
      messageData.id ||
      `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    fromMe,
    type,
    text,
    ...(senderJid ? { senderJid } : {}),
    ...(senderLid ? { senderLid } : {}),
    ...(senderPushName ? { pushName: senderPushName } : {}),
    ...(normalizedQuoted ? { quoted: normalizedQuoted } : {}),
    ...(isMedia
      ? {
          mediaUrl,
          mimetype,
          mediaExpired,
          rawMsg,
          ...(type === 'image'
            ? { isThumbnail }
            : type === 'audio'
              ? { seconds, ptt }
              : { thumbnailUrl, seconds, gifPlayback }),
        }
      : {}),
    timestamp: normalizeTimestamp(messageData.timestamp, { fallbackNow: true }),
    ...(resolvedStatus ? { status: resolvedStatus } : {}),
  };

  let list = messagesMap.get(chatId);
  if (!list) {
    list = [];
    messagesMap.set(chatId, list);
  }

  const duplicate = list.find((item) => item.id === normalizedMessage.id);
  if (duplicate) {
    let updatedExisting = false;
    if (
      resolvedStatus &&
      duplicate.status !== resolvedStatus &&
      canAdvanceAck(duplicate.status, resolvedStatus)
    ) {
      duplicate.status = resolvedStatus;
      updatedExisting = true;
    }
    if (!duplicate.senderJid && senderJid) {
      duplicate.senderJid = senderJid;
      updatedExisting = true;
    }
    if (!duplicate.senderLid && senderLid) {
      duplicate.senderLid = senderLid;
      updatedExisting = true;
    }
    if (!duplicate.pushName && senderPushName) {
      duplicate.pushName = senderPushName;
      updatedExisting = true;
    }
    if (type === 'video' && !duplicate.thumbnailUrl && thumbnailUrl) {
      duplicate.thumbnailUrl = thumbnailUrl;
      updatedExisting = true;
    }
    if (
      isMedia &&
      mediaUrl &&
      (!duplicate.mediaUrl || duplicate.isThumbnail) &&
      !isThumbnail
    ) {
      duplicate.mediaUrl = mediaUrl;
      if (type === 'image') {
        duplicate.isThumbnail = false;
      }
      duplicate.mediaExpired = false;
      duplicate.rawMsg = null;
      updatedExisting = true;
    }
    if (updatedExisting) {
      scheduleCacheSave();
    }
    return {
      added: false,
      updated: updatedExisting,
      message: sanitizeMessageForClient(duplicate, chatId),
      chat: chatsMap.get(chatId) ? { ...chatsMap.get(chatId) } : null,
    };
  }

  list.push(normalizedMessage);
  list.sort((a, b) => a.timestamp - b.timestamp);

  if (list.length > MAX_MESSAGES_PER_CHAT) {
    const evicted = list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
    const rawBucket = rawMessagesMap.get(chatId);
    if (rawBucket) {
      for (const oldMsg of evicted) {
        rawBucket.delete(oldMsg.id);
      }
    }
  }

  const existingChat = chatsMap.get(chatId);
  const latestMessage = list[list.length - 1];
  const shouldIncrementUnread = Boolean(options.incrementUnread) && !fromMe;

  if (shouldIncrementUnread) {
    const cleanKey = sanitizeWAKey(options.waKey);
    if (cleanKey) {
      let keys = unreadKeysMap.get(chatId);
      if (!keys) {
        keys = [];
        unreadKeysMap.set(chatId, keys);
      }
      if (!keys.some((k) => k.id === cleanKey.id)) {
        keys.push(cleanKey);
        if (keys.length > MAX_MESSAGES_PER_CHAT) {
          keys.splice(0, keys.length - MAX_MESSAGES_PER_CHAT);
        }
      }
    }
  }

  const cleanAnchorKey = sanitizeWAKey(options.waKey || messageData?.rawMsg?.key);
  if (cleanAnchorKey) {
    saveChatHistoryAnchor(chatId, cleanAnchorKey, normalizedMessage.timestamp);
  }

  if (!fromMe && options.pushName && !chatId.endsWith('@g.us')) {
    // Registra pushName únicamente como notify (nunca sobrescribe contact.name de agenda)
    upsertContacts([{ id: chatId, notify: options.pushName }]);
  }

  const updatedChat = upsertChat({
    id: chatId,
    subject: existingChat?.subject,
    name: chatId.endsWith('@g.us') ? existingChat?.name : undefined,
    lastMessage: formatMessagePreview(latestMessage),
    timestamp: latestMessage.timestamp,
    unreadCount: shouldIncrementUnread
      ? (existingChat?.unreadCount ?? 0) + 1
      : existingChat?.unreadCount ?? 0,
  });

  return {
    added: true,
    updated: false,
    message: sanitizeMessageForClient(normalizedMessage, chatId),
    chat: updatedChat,
  };
}

/**
 * Cachea el Data URL completo descargado bajo demanda y libera rawMsg para optimizar RAM.
 */
export function attachMediaUrl(rawChatId, messageId, mediaUrl, mimetype = null) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId || typeof mediaUrl !== 'string' || !mediaUrl) {
    return null;
  }

  const list = messagesMap.get(chatId);
  if (!list) {
    return null;
  }

  const target = list.find((msg) => msg.id === messageId);
  if (!target) {
    return null;
  }

  target.mediaUrl = mediaUrl;
  if (mimetype) {
    target.mimetype = mimetype;
  }
  target.isThumbnail = false;
  target.mediaExpired = false;
  target.rawMsg = null;
  scheduleCacheSave();

  return sanitizeMessageForClient(target, chatId);
}

/**
 * Marca un archivo multimedia histórico como expirado conservando rawMsg para reintentos manuales.
 */
export function markMediaExpired(rawChatId, messageId) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId) {
    return null;
  }

  const list = messagesMap.get(chatId);
  if (!list) {
    return null;
  }

  const target = list.find((msg) => msg.id === messageId);
  if (!target) {
    return null;
  }

  target.mediaExpired = true;
  scheduleCacheSave();

  return sanitizeMessageForClient(target, chatId);
}

/**
 * Limpia la bandera `mediaExpired` para permitir un reintento limpio desde `'media:retry'`.
 */
export function resetMediaExpired(rawChatId, messageId) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId) {
    return null;
  }

  const list = messagesMap.get(chatId);
  if (!list) {
    return null;
  }

  const target = list.find((msg) => msg.id === messageId);
  if (!target) {
    return null;
  }

  if (target.mediaExpired) {
    target.mediaExpired = false;
    scheduleCacheSave();
  }

  return target;
}

/**
 * Actualiza rawMsg en memoria tras `sock.updateMediaMessage` para persistir los enlaces CDN vigentes.
 */
export function updateRawMessageMedia(rawChatId, messageId, updatedRawMsg) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId || !updatedRawMsg) {
    return null;
  }

  const list = messagesMap.get(chatId);
  if (!list) {
    return null;
  }

  const target = list.find((msg) => msg.id === messageId);
  if (!target) {
    return null;
  }

  target.rawMsg = updatedRawMsg;
  target.mediaExpired = false;
  scheduleCacheSave();
  return target;
}

/**
 * Guarda una referencia ligera del mensaje original para responder a Baileys getMessage(key).
 */
export function saveRawMessage(rawChatId, messageId, rawMessageContent) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId || !rawMessageContent) {
    return;
  }

  let bucket = rawMessagesMap.get(chatId);
  if (!bucket) {
    bucket = new Map();
    rawMessagesMap.set(chatId, bucket);
  }

  bucket.set(messageId, rawMessageContent);

  // Mantiene el tamaño acotado en RAM igual que messagesMap
  while (bucket.size > MAX_MESSAGES_PER_CHAT) {
    const oldestKey = bucket.keys().next().value;
    bucket.delete(oldestKey);
  }
}

/**
 * Devuelve el contenido original del mensaje (o fallback conversation) para descifrado/reintentos de Baileys.
 */
export function getRawMessage(rawChatId, messageId) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId) {
    return undefined;
  }

  const bucket = rawMessagesMap.get(chatId);
  if (bucket?.has(messageId)) {
    return bucket.get(messageId);
  }

  const list = messagesMap.get(chatId);
  const stored = list?.find((msg) => msg.id === messageId);
  if (stored?.text) {
    return { conversation: stored.text };
  }

  return undefined;
}

/**
 * Actualiza el estado de entrega/lectura de un mensaje en memoria.
 */
export function updateMessageStatus(rawChatId, messageId, status) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId || !status) {
    return null;
  }

  const list = messagesMap.get(chatId);
  if (!list) {
    return null;
  }

  const target = list.find((msg) => msg.id === messageId);
  if (!target) {
    return null;
  }

  if (!canAdvanceAck(target.status, status)) {
    return sanitizeMessageForClient(target, chatId);
  }

  target.status = status;
  scheduleCacheSave();
  return sanitizeMessageForClient(target, chatId);
}

function getStoredMessageCount(chatId) {
  return messagesMap.get(chatId)?.length || 0;
}

/**
 * Devuelve todos los chats priorizando siempre conversaciones con mensajes reales o timestamp > 0
 * sobre grupos/chats vacíos (timestamp === 0 y sin mensajes), ordenados de más reciente a más antiguo.
 */
export function getChats() {
  return Array.from(chatsMap.values())
    .map((chat) => {
      const messageCount = getStoredMessageCount(chat.id);
      const dynamicName = resolveChatName(chat.id, {
        subject: chat.subject,
        name: chat.name,
      });
      return {
        ...chat,
        name: dynamicName || chat.name,
        hasMessages: messageCount > 0,
      };
    })
    .sort((a, b) => {
      const aHasRealActivity = a.hasMessages || (a.timestamp || 0) > 0;
      const bHasRealActivity = b.hasMessages || (b.timestamp || 0) > 0;

      if (aHasRealActivity !== bHasRealActivity) {
        return bHasRealActivity ? 1 : -1;
      }

      if ((b.timestamp || 0) !== (a.timestamp || 0)) {
        return (b.timestamp || 0) - (a.timestamp || 0);
      }

      const countDiff =
        getStoredMessageCount(b.id) - getStoredMessageCount(a.id);
      if (countDiff !== 0) {
        return countDiff;
      }

      return (a.name || '').localeCompare(b.name || '');
    });
}

function normalizeSearchText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Busca sobre TODOS los chats en memoria (por nombre, JID o último mensaje),
 * devolviendo hasta `limit` (20 por defecto) ordenados por actividad reciente.
 */
export function searchChats(query = '', limit = 20) {
  const safeLimit = Math.max(1, Math.min(50, Number.parseInt(limit, 10) || 20));
  const normalizedQuery = normalizeSearchText(query).trim();
  const allChats = getChats();

  if (!normalizedQuery) {
    const initial = allChats.slice(0, CHATS_PAGE_SIZE);
    return {
      query: '',
      chats: initial,
      totalMatches: allChats.length,
    };
  }

  const matches = allChats.filter((chat) => {
    const name = normalizeSearchText(chat.name);
    const id = normalizeSearchText(chat.id);
    const preview = normalizeSearchText(chat.lastMessage);
    return (
      name.includes(normalizedQuery) ||
      id.includes(normalizedQuery) ||
      preview.includes(normalizedQuery)
    );
  });

  return {
    query: String(query).trim(),
    chats: matches.slice(0, safeLimit),
    totalMatches: matches.length,
  };
}

/**
 * Devuelve una página de chats ordenados por actividad reciente (15 en 15 por defecto).
 */
export function getChatsPage(offset = 0, limit = CHATS_PAGE_SIZE, searchQuery = '') {
  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
  const safeLimit = Math.max(1, Math.min(50, Number.parseInt(limit, 10) || CHATS_PAGE_SIZE));
  const query = typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : '';

  const allChats = getChats();
  const filtered = query
    ? allChats.filter((chat) => {
        const name = (chat.name || '').toLowerCase();
        const preview = (chat.lastMessage || '').toLowerCase();
        const id = (chat.id || '').toLowerCase();
        return name.includes(query) || preview.includes(query) || id.includes(query);
      })
    : allChats;

  const page = filtered.slice(safeOffset, safeOffset + safeLimit);

  return {
    chats: page,
    offset: safeOffset,
    totalChats: filtered.length,
    hasMore: safeOffset + page.length < filtered.length,
  };
}

/**
 * Devuelve todos los mensajes almacenados en memoria para un chat (hasta 200, sin rawMsg por defecto).
 */
export function getMessageById(rawChatId, messageId) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId || !messageId) {
    return null;
  }
  const list = messagesMap.get(chatId);
  if (!list) {
    return null;
  }
  const found = list.find((msg) => msg.id === messageId);
  if (!found) {
    return null;
  }
  const rawFallback = found.rawMsg || getRawMessage(chatId, messageId) || null;
  return {
    ...found,
    rawMsg: found.rawMsg
      ? found.rawMsg
      : rawFallback
        ? {
            key: {
              remoteJid: chatId,
              id: found.id,
              fromMe: Boolean(found.fromMe),
              ...(found.senderJid ? { participant: found.senderJid } : {}),
            },
            message: rawFallback,
          }
        : null,
  };
}

export function getChatMessages(rawChatId, { includeRaw = false } = {}) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId) {
    return [];
  }

  const list = messagesMap.get(chatId);
  if (!list) {
    return [];
  }
  return list.map((msg) =>
    includeRaw ? { ...msg } : sanitizeMessageForClient(msg, chatId)
  );
}

/**
 * Devuelve un bloque paginado de mensajes (30 en 30 desde los más recientes hacia los más antiguos).
 * Usa includeRaw: true únicamente en backend cuando se requiera hidratar multimedia bajo demanda.
 */
export function getChatMessagesPage(
  rawChatId,
  offset = 0,
  limit = MESSAGES_PAGE_SIZE,
  { includeRaw = false } = {}
) {
  const chatId = canonicalizeChatId(rawChatId);
  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
  const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || MESSAGES_PAGE_SIZE));

  if (!chatId) {
    return {
      chatId: rawChatId || null,
      messages: [],
      offset: safeOffset,
      totalMessages: 0,
      hasMore: false,
    };
  }

  const list = messagesMap.get(chatId) || [];
  const total = list.length;
  const end = Math.max(0, total - safeOffset);
  const start = Math.max(0, end - safeLimit);
  const slice = list
    .slice(start, end)
    .map((msg) =>
      includeRaw ? { ...msg } : sanitizeMessageForClient(msg, chatId)
    );

  return {
    chatId,
    messages: slice,
    offset: safeOffset,
    totalMessages: total,
    hasMore: start > 0,
  };
}

/**
 * Reinicia el contador de no leídos en memoria al seleccionar un chat y devuelve las claves pendientes de lectura.
 */
export function markChatAsRead(rawChatId) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId) {
    return { chat: null, hadUnread: false, readKeys: [] };
  }

  const existing = chatsMap.get(chatId);
  const readKeys = unreadKeysMap.get(chatId) || [];
  unreadKeysMap.delete(chatId);

  if (!existing) {
    return { chat: null, hadUnread: false, readKeys };
  }

  const hadUnread = existing.unreadCount > 0;
  existing.unreadCount = 0;

  if (hadUnread) {
    scheduleCacheSave();
  }

  return {
    chat: { ...existing },
    hadUnread,
    readKeys,
  };
}

/**
 * Registra la clave más antigua conocida de un chat como ancla para sock.fetchMessageHistory.
 */
export function saveChatHistoryAnchor(rawChatId, rawKey, rawTimestamp) {
  const chatId = canonicalizeChatId(rawChatId);
  const cleanKey = sanitizeWAKey(rawKey);
  const timestamp = normalizeTimestamp(rawTimestamp, { fallbackNow: false });

  if (!chatId || !cleanKey || timestamp <= 0) {
    return;
  }

  const existing = chatAnchorsMap.get(chatId);
  if (!existing || timestamp < existing.timestamp) {
    chatAnchorsMap.set(chatId, { key: cleanKey, timestamp });
    scheduleCacheSave();
  }
}

/**
 * Devuelve la clave ancla más antigua conocida para solicitar historial bajo demanda a Baileys.
 */
export function getChatHistoryAnchor(rawChatId) {
  const chatId = canonicalizeChatId(rawChatId);
  if (!chatId) {
    return null;
  }

  const anchor = chatAnchorsMap.get(chatId);
  if (anchor?.key) {
    return {
      key: { ...anchor.key },
      timestamp: anchor.timestamp,
    };
  }

  return null;
}

function toBinaryBuffer(val) {
  if (!val) {
    return undefined;
  }
  if (Buffer.isBuffer(val)) {
    return val;
  }
  if (val instanceof Uint8Array || ArrayBuffer.isView(val)) {
    return Buffer.from(val.buffer, val.byteOffset, val.byteLength);
  }
  if (val && typeof val === 'object' && typeof val.__b64 === 'string') {
    return Buffer.from(val.__b64, 'base64');
  }
  if (val && typeof val === 'object' && val.type === 'Buffer') {
    if (typeof val.data === 'string') {
      return Buffer.from(val.data, 'base64');
    }
    if (Array.isArray(val.data)) {
      return Buffer.from(val.data);
    }
  }
  return undefined;
}

function compactRawMsgForCache(rawMsg) {
  let msgBody = rawMsg?.message;
  for (let depth = 0; depth < 4 && msgBody; depth += 1) {
    if (msgBody.ephemeralMessage?.message) {
      msgBody = msgBody.ephemeralMessage.message;
    } else if (msgBody.viewOnceMessage?.message) {
      msgBody = msgBody.viewOnceMessage.message;
    } else if (msgBody.viewOnceMessageV2?.message) {
      msgBody = msgBody.viewOnceMessageV2.message;
    } else if (msgBody.documentWithCaptionMessage?.message) {
      msgBody = msgBody.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }

  const mediaField = msgBody?.imageMessage
    ? 'imageMessage'
    : msgBody?.audioMessage
      ? 'audioMessage'
      : msgBody?.videoMessage
        ? 'videoMessage'
        : null;
  if (!rawMsg?.key || !mediaField) {
    return null;
  }

  const mediaNode = msgBody[mediaField];
  const baseFields = {
    url: mediaNode.url,
    directPath: mediaNode.directPath,
    mimetype: mediaNode.mimetype,
    fileLength: mediaNode.fileLength,
    mediaKeyTimestamp: mediaNode.mediaKeyTimestamp,
    mediaKey: toBinaryBuffer(mediaNode.mediaKey),
    fileSha256: toBinaryBuffer(mediaNode.fileSha256),
    fileEncSha256: toBinaryBuffer(mediaNode.fileEncSha256),
  };

  if (mediaField === 'imageMessage') {
    baseFields.caption = mediaNode.caption;
  } else if (mediaField === 'videoMessage') {
    baseFields.caption = mediaNode.caption;
    baseFields.seconds = mediaNode.seconds;
    baseFields.gifPlayback = Boolean(mediaNode.gifPlayback);
  } else {
    baseFields.seconds = mediaNode.seconds;
    baseFields.ptt = Boolean(mediaNode.ptt);
  }

  // Conserva únicamente metadatos livianos de descifrado serializables vía BufferJSON
  return {
    key: sanitizeWAKey(rawMsg.key),
    messageTimestamp: normalizeTimestamp(rawMsg.messageTimestamp, {
      fallbackNow: false,
    }),
    message: {
      [mediaField]: baseFields,
    },
  };
}

function restoreCompactRawMsg(cachedRaw) {
  const mediaField = cachedRaw?.message?.imageMessage
    ? 'imageMessage'
    : cachedRaw?.message?.audioMessage
      ? 'audioMessage'
      : cachedRaw?.message?.videoMessage
        ? 'videoMessage'
        : null;
  if (!cachedRaw?.key || !mediaField) {
    return null;
  }

  const mediaNode = cachedRaw.message[mediaField];
  return {
    key: cachedRaw.key,
    messageTimestamp: cachedRaw.messageTimestamp,
    message: {
      [mediaField]: {
        ...mediaNode,
        mediaKey: toBinaryBuffer(mediaNode.mediaKey) || mediaNode.mediaKey,
        fileSha256: toBinaryBuffer(mediaNode.fileSha256) || mediaNode.fileSha256,
        fileEncSha256:
          toBinaryBuffer(mediaNode.fileEncSha256) || mediaNode.fileEncSha256,
      },
    },
  };
}

function resolveCachedMediaUrl(cachedMsg) {
  const stored = cachedMsg?.mediaUrl;
  if (typeof stored === 'string' && stored.startsWith(MEDIA_CACHE_URL_PREFIX)) {
    const fileName = path.basename(stored);
    if (existsSync(path.join(MEDIA_CACHE_DIR, fileName))) {
      return stored;
    }
  }
  return findCachedMediaUrl(cachedMsg?.id);
}

function lightweightMediaUrl(msg) {
  return typeof msg?.mediaUrl === 'string' &&
    msg.mediaUrl.startsWith(MEDIA_CACHE_URL_PREFIX)
    ? { mediaUrl: msg.mediaUrl }
    : {};
}

function serializeMessageForCache(msg) {
  if (!msg) {
    return null;
  }

  const senderFields = {
    ...(msg.senderJid ? { senderJid: msg.senderJid } : {}),
    ...(msg.senderLid ? { senderLid: msg.senderLid } : {}),
    ...(msg.pushName ? { pushName: msg.pushName } : {}),
    ...(msg.quoted ? { quoted: msg.quoted } : {}),
  };

  if (msg.type === 'image') {
    const compactRaw = compactRawMsgForCache(msg.rawMsg);
    return {
      id: msg.id,
      fromMe: Boolean(msg.fromMe),
      type: 'image',
      text: typeof msg.text === 'string' ? msg.text : '',
      mimetype: msg.mimetype || 'image/jpeg',
      timestamp: msg.timestamp,
      mediaExpired: Boolean(msg.mediaExpired),
      ...lightweightMediaUrl(msg),
      ...senderFields,
      ...(msg.status ? { status: msg.status } : {}),
      ...(compactRaw ? { rawMsg: compactRaw } : {}),
    };
  }

  if (msg.type === 'audio') {
    const compactRaw = compactRawMsgForCache(msg.rawMsg);
    return {
      id: msg.id,
      fromMe: Boolean(msg.fromMe),
      type: 'audio',
      text: '',
      mimetype: msg.mimetype || 'audio/ogg; codecs=opus',
      seconds: Number(msg.seconds) || 0,
      ptt: Boolean(msg.ptt),
      timestamp: msg.timestamp,
      mediaExpired: Boolean(msg.mediaExpired),
      ...lightweightMediaUrl(msg),
      ...senderFields,
      ...(msg.status ? { status: msg.status } : {}),
      ...(compactRaw ? { rawMsg: compactRaw } : {}),
    };
  }

  if (msg.type === 'video') {
    const compactRaw = compactRawMsgForCache(msg.rawMsg);
    return {
      id: msg.id,
      fromMe: Boolean(msg.fromMe),
      type: 'video',
      text: typeof msg.text === 'string' ? msg.text : '',
      mimetype: msg.mimetype || 'video/mp4',
      seconds: Number(msg.seconds) || 0,
      gifPlayback: Boolean(msg.gifPlayback),
      timestamp: msg.timestamp,
      mediaExpired: Boolean(msg.mediaExpired),
      ...lightweightMediaUrl(msg),
      ...(typeof msg.thumbnailUrl === 'string' && msg.thumbnailUrl
        ? { thumbnailUrl: msg.thumbnailUrl }
        : {}),
      ...senderFields,
      ...(msg.status ? { status: msg.status } : {}),
      ...(compactRaw ? { rawMsg: compactRaw } : {}),
    };
  }

  return {
    id: msg.id,
    fromMe: Boolean(msg.fromMe),
    type: 'text',
    text: typeof msg.text === 'string' ? msg.text : '',
    timestamp: msg.timestamp,
    ...senderFields,
    ...(msg.status ? { status: msg.status } : {}),
  };
}

function scheduleCacheSave() {
  if (cacheLoading) {
    return;
  }
  cacheDirty = true;
  if (cacheSaveTimer) {
    return;
  }
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    if (cacheDirty) {
      flushSessionCacheSync(activeCacheFile);
    }
  }, CACHE_SAVE_DEBOUNCE_MS);
  cacheSaveTimer.unref?.();
}

/**
 * Escribe de forma atómica el caché liviano en JSON (metadatos de chats + últimos 50 mensajes sin Base64 pesados).
 */
export function flushSessionCacheSync(filePath = activeCacheFile) {
  if (cacheSaveTimer) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = null;
  }

  try {
    const serializedMessages = {};
    for (const [chatId, list] of messagesMap.entries()) {
      const recent =
        list.length > CACHE_MAX_MESSAGES_PER_CHAT
          ? list.slice(list.length - CACHE_MAX_MESSAGES_PER_CHAT)
          : list;
      const compacted = recent
        .map(serializeMessageForCache)
        .filter(
          (item) =>
            item &&
            (item.type === 'text' ||
              item.type === 'audio' ||
              item.rawMsg ||
              item.mediaUrl ||
              item.text ||
              item.mediaExpired)
        );
      if (compacted.length > 0) {
        serializedMessages[chatId] = compacted;
      }
    }

    const uniqueContacts = new Map();
    for (const contact of contactsMap.values()) {
      const key = canonicalizeChatId(contact?.id) || normalizeJid(contact?.id || '');
      if (!key) {
        continue;
      }
      uniqueContacts.set(key, mergeContactRecords(uniqueContacts.get(key), contact));
    }

    const payload = {
      version: 2,
      savedAt: Date.now(),
      chats: Array.from(chatsMap.values()),
      contacts: Array.from(uniqueContacts.values()),
      jidAliases: Array.from(jidAliasMap.entries()),
      chatAnchors: Array.from(chatAnchorsMap.entries()),
      messages: serializedMessages,
    };

    writeFileAtomicSync(filePath, JSON.stringify(payload, BufferJSON.replacer));
    cacheDirty = false;
    return true;
  } catch (error) {
    console.error('[Cache] Error al guardar session_cache.json:', error.message);
    return false;
  }
}

/**
 * Carga session_cache.json en memoria RAM al arrancar el servidor.
 */
export function loadSessionCache(filePath = DEFAULT_CACHE_FILE) {
  activeCacheFile = filePath;
  const tmpFallback = `${filePath}.tmp`;
  if (!existsSync(filePath) && !existsSync(tmpFallback)) {
    return { loaded: false, chatsCount: 0, messagesCount: 0 };
  }

  cacheLoading = true;
  let loadedMessagesCount = 0;

  try {
    let data = null;
    for (const candidate of [filePath, tmpFallback]) {
      if (!existsSync(candidate)) {
        continue;
      }
      try {
        data = JSON.parse(readFileSync(candidate, 'utf8'), BufferJSON.reviver);
        break;
      } catch (parseError) {
        console.warn(
          `[Cache] ${path.basename(candidate)} ilegible (${parseError.message}). Probando respaldo...`
        );
      }
    }
    if (!data) {
      throw new Error('No hay un session_cache.json válido');
    }

    if (Array.isArray(data?.jidAliases)) {
      for (const [alias, canonical] of data.jidAliases) {
        const normAlias = normalizeJid(alias);
        const normCanonical = normalizeJid(canonical);
        if (isSupportedChatId(normAlias) && isSupportedChatId(normCanonical)) {
          jidAliasMap.set(normAlias, normCanonical);
        }
      }
    }

    if (Array.isArray(data?.contacts)) {
      const normalizedContacts = [];
      for (const entry of data.contacts) {
        if (Array.isArray(entry)) {
          const [id, value] = entry;
          if (typeof value === 'string' && value) {
            normalizedContacts.push({ id, name: value });
          } else if (value && typeof value === 'object') {
            normalizedContacts.push({ id, ...value });
          }
        } else if (entry && typeof entry === 'object' && entry.id) {
          normalizedContacts.push(entry);
        }
      }
      if (normalizedContacts.length > 0) {
        upsertContacts(normalizedContacts);
      }
    }

    if (Array.isArray(data?.chatAnchors)) {
      for (const [id, anchor] of data.chatAnchors) {
        const canonical = canonicalizeChatId(id);
        const cleanKey = sanitizeWAKey(anchor?.key);
        const ts = normalizeTimestamp(anchor?.timestamp, { fallbackNow: false });
        if (canonical && cleanKey && ts > 0) {
          chatAnchorsMap.set(canonical, { key: cleanKey, timestamp: ts });
        }
      }
    }

    if (Array.isArray(data?.chats)) {
      for (const chat of data.chats) {
        upsertChat(chat);
      }
    }

    if (data?.messages && typeof data.messages === 'object') {
      const nowMs = Date.now();
      const shouldRescueExpiredFlag = (cachedMsg, restoredRaw) => {
        if (!restoredRaw || !cachedMsg?.mediaExpired) {
          return false;
        }
        const ts = normalizeTimestamp(cachedMsg.timestamp, {
          fallbackNow: false,
        });
        return ts > 0 && nowMs - ts < MEDIA_RESCUE_MAX_AGE_MS;
      };

      for (const [rawChatId, list] of Object.entries(data.messages)) {
        const chatId = canonicalizeChatId(rawChatId);
        if (!chatId || !Array.isArray(list)) {
          continue;
        }
        for (const msg of list) {
          if (!msg) {
            continue;
          }
          if (msg.type === 'image') {
            const restoredRaw = restoreCompactRawMsg(msg.rawMsg);
            const cachedMediaUrl = resolveCachedMediaUrl(msg);
            const rescued = shouldRescueExpiredFlag(msg, restoredRaw);
            const saved = addMessage(chatId, {
              id: msg.id,
              fromMe: msg.fromMe,
              type: 'image',
              text: msg.text || '',
              mediaUrl: cachedMediaUrl,
              mimetype: msg.mimetype || 'image/jpeg',
              isThumbnail: false,
              mediaExpired: cachedMediaUrl
                ? false
                : restoredRaw
                  ? rescued
                    ? false
                    : Boolean(msg.mediaExpired)
                  : true,
              rawMsg: cachedMediaUrl ? null : restoredRaw,
              senderJid: msg.senderJid,
              senderLid: msg.senderLid,
              pushName: msg.pushName,
              quoted: msg.quoted || null,
              timestamp: msg.timestamp,
              status: msg.status,
            });
            if (saved.added) {
              loadedMessagesCount += 1;
            }
          } else if (msg.type === 'audio') {
            const restoredRaw = restoreCompactRawMsg(msg.rawMsg);
            const cachedMediaUrl = resolveCachedMediaUrl(msg);
            const rescued = shouldRescueExpiredFlag(msg, restoredRaw);
            const saved = addMessage(chatId, {
              id: msg.id,
              fromMe: msg.fromMe,
              type: 'audio',
              text: '',
              mediaUrl: cachedMediaUrl,
              mimetype: msg.mimetype || 'audio/ogg; codecs=opus',
              seconds: Number(msg.seconds) || 0,
              ptt: Boolean(msg.ptt),
              mediaExpired: cachedMediaUrl
                ? false
                : restoredRaw
                  ? rescued
                    ? false
                    : Boolean(msg.mediaExpired)
                  : true,
              rawMsg: cachedMediaUrl ? null : restoredRaw,
              senderJid: msg.senderJid,
              senderLid: msg.senderLid,
              pushName: msg.pushName,
              quoted: msg.quoted || null,
              timestamp: msg.timestamp,
              status: msg.status,
            });
            if (saved.added) {
              loadedMessagesCount += 1;
            }
          } else if (msg.type === 'video') {
            const restoredRaw = restoreCompactRawMsg(msg.rawMsg);
            const cachedMediaUrl = resolveCachedMediaUrl(msg);
            const rescued = shouldRescueExpiredFlag(msg, restoredRaw);
            const saved = addMessage(chatId, {
              id: msg.id,
              fromMe: msg.fromMe,
              type: 'video',
              text: msg.text || '',
              mediaUrl: cachedMediaUrl,
              thumbnailUrl: msg.thumbnailUrl || null,
              mimetype: msg.mimetype || 'video/mp4',
              seconds: Number(msg.seconds) || 0,
              gifPlayback: Boolean(msg.gifPlayback),
              mediaExpired: cachedMediaUrl
                ? false
                : restoredRaw
                  ? rescued
                    ? false
                    : Boolean(msg.mediaExpired)
                  : true,
              rawMsg: cachedMediaUrl ? null : restoredRaw,
              senderJid: msg.senderJid,
              senderLid: msg.senderLid,
              pushName: msg.pushName,
              quoted: msg.quoted || null,
              timestamp: msg.timestamp,
              status: msg.status,
            });
            if (saved.added) {
              loadedMessagesCount += 1;
            }
          } else if (msg.text) {
            const saved = addMessage(chatId, {
              id: msg.id,
              fromMe: msg.fromMe,
              type: 'text',
              text: msg.text,
              senderJid: msg.senderJid,
              senderLid: msg.senderLid,
              pushName: msg.pushName,
              quoted: msg.quoted || null,
              timestamp: msg.timestamp,
              status: msg.status,
            });
            if (saved.added) {
              loadedMessagesCount += 1;
            }
          }
        }
      }
    }

    refreshAllChatNames();
    cacheDirty = false;

    const namedContactsCount = countNamedContacts();
    return {
      loaded: true,
      chatsCount: chatsMap.size,
      messagesCount: loadedMessagesCount,
      namedContactsCount,
    };
  } catch (error) {
    console.warn('[Cache] No se pudo leer session_cache.json:', error.message);
    return {
      loaded: false,
      chatsCount: 0,
      messagesCount: 0,
      namedContactsCount: 0,
    };
  } finally {
    cacheLoading = false;
  }
}

export function countNamedContacts() {
  const unique = new Set();
  for (const contact of contactsMap.values()) {
    const key = canonicalizeChatId(contact?.id) || contact?.id;
    if (
      key &&
      contact?.name &&
      !isFallbackName(key, contact.name) &&
      !String(key).endsWith('@g.us')
    ) {
      unique.add(key);
    }
  }
  return unique.size;
}

/**
 * Elimina session_cache.json y cancela guardados pendientes (ej. al cerrar sesión).
 */
export function deleteSessionCache(filePath = activeCacheFile) {
  if (cacheSaveTimer) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = null;
  }
  cacheDirty = false;

  try {
    rmSync(filePath, { force: true });
    rmSync(`${filePath}.tmp`, { force: true });
  } catch (error) {
    console.error('[Cache] No se pudo eliminar session_cache.json:', error.message);
  }
}

/**
 * Devuelve el estado inicial paginado (primeros 15 chats) para sincronizar un navegador recién conectado.
 */
export function getInitialState() {
  return getChatsPage(0, CHATS_PAGE_SIZE);
}

/**
 * Limpia completamente la memoria RAM (por ejemplo al cerrar sesión).
 */
export function clearStore() {
  if (cacheSaveTimer) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = null;
  }
  cacheDirty = false;
  chatsMap.clear();
  messagesMap.clear();
  rawMessagesMap.clear();
  contactsMap.clear();
  unreadKeysMap.clear();
  jidAliasMap.clear();
  chatAnchorsMap.clear();
}
