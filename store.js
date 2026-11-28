export const MAX_MESSAGES_PER_CHAT = 50;

const chatsMap = new Map();
const messagesMap = new Map();
const contactsMap = new Map();
const unreadKeysMap = new Map();

/**
 * Normaliza timestamps de Baileys (number, BigInt o protobuf Long) a milisegundos epoch.
 */
export function normalizeTimestamp(rawTimestamp) {
  if (rawTimestamp == null) {
    return Date.now();
  }

  let value = rawTimestamp;
  if (typeof value === 'object') {
    if (typeof value.toNumber === 'function') {
      value = value.toNumber();
    } else if (typeof value.low === 'number') {
      value = value.low;
    }
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return Date.now();
  }

  // Baileys suele entregar epoch en segundos; normalizamos a milisegundos.
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

/**
 * Desenvuelve contenedores comunes de Baileys (ephemeralMessage, viewOnceMessage, etc.).
 */
export function unwrapWAMessageContent(waMessage) {
  let content = waMessage?.message;
  let guard = 0;

  while (content && guard < 5) {
    if (content.ephemeralMessage?.message) {
      content = content.ephemeralMessage.message;
    } else if (content.viewOnceMessage?.message) {
      content = content.viewOnceMessage.message;
    } else if (content.viewOnceMessageV2?.message) {
      content = content.viewOnceMessageV2.message;
    } else if (content.viewOnceMessageV2Extension?.message) {
      content = content.viewOnceMessageV2Extension.message;
    } else if (content.documentWithCaptionMessage?.message) {
      content = content.documentWithCaptionMessage.message;
    } else {
      break;
    }
    guard += 1;
  }

  return content || null;
}

/**
 * Extrae únicamente texto plano de mensajes Baileys (conversation o extendedTextMessage).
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

  return {
    imageMessage,
    caption,
    mimetype,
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
    chatId.length > 0 &&
    chatId !== 'status@broadcast'
  );
}

function fallbackNameFromJid(chatId) {
  return chatId.split('@')[0] || chatId;
}

function isFallbackName(chatId, name) {
  if (!name) {
    return true;
  }
  const fallback = fallbackNameFromJid(chatId);
  return name === fallback || name === chatId;
}

function resolveChatName(chatId, preferredName, existingName) {
  const contactName = contactsMap.get(chatId);
  if (preferredName && !isFallbackName(chatId, preferredName)) {
    return preferredName;
  }
  if (contactName && !isFallbackName(chatId, contactName)) {
    return contactName;
  }
  if (existingName && !isFallbackName(chatId, existingName)) {
    return existingName;
  }
  return preferredName || contactName || existingName || fallbackNameFromJid(chatId);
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
  return message.text || '';
}

/**
 * Registra o actualiza nombres de contactos (soportando JID estándar y LID de Baileys v7).
 */
export function upsertContacts(contacts = []) {
  for (const contact of contacts) {
    const displayName =
      contact?.name || contact?.notify || contact?.verifiedName || contact?.subject;
    if (!displayName) {
      continue;
    }

    const candidateIds = [
      contact?.id,
      contact?.lid,
      contact?.phoneNumber,
    ].filter((cid) => isSupportedChatId(cid));

    for (const id of candidateIds) {
      contactsMap.set(id, displayName);

      const existingChat = chatsMap.get(id);
      if (existingChat && isFallbackName(id, existingChat.name)) {
        existingChat.name = displayName;
      }
    }
  }
}

/**
 * Extrae el JID más legible/consistente de un mensaje de Baileys.
 */
export function resolveMessageChatId(waMessage) {
  const key = waMessage?.key;
  if (!key) {
    return null;
  }
  const candidate = key.remoteJid;
  return isSupportedChatId(candidate) ? candidate : null;
}

/**
 * Agrupa y ordena cronológicamente un lote histórico de mensajes, conservando los últimos 50 por chat.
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
        normalizeTimestamp(a.messageTimestamp) -
        normalizeTimestamp(b.messageTimestamp)
    );
    const recentSlice =
      bucket.length > limitPerChat
        ? bucket.slice(bucket.length - limitPerChat)
        : bucket;
    ordered.push(...recentSlice);
  }

  ordered.sort(
    (a, b) =>
      normalizeTimestamp(a.messageTimestamp) -
      normalizeTimestamp(b.messageTimestamp)
  );
  return ordered;
}

/**
 * Inserta o actualiza un chat activo en memoria.
 */
export function upsertChat(chatData) {
  const id = chatData?.id;
  if (!isSupportedChatId(id)) {
    return null;
  }

  const existing = chatsMap.get(id);
  const incomingName = chatData.name || chatData.subject || chatData.notify;
  const incomingTimestamp =
    chatData.timestamp != null
      ? normalizeTimestamp(chatData.timestamp)
      : chatData.conversationTimestamp != null
        ? normalizeTimestamp(chatData.conversationTimestamp)
        : existing?.timestamp ?? 0;

  const unreadCount =
    typeof chatData.unreadCount === 'number' && chatData.unreadCount >= 0
      ? chatData.unreadCount
      : existing?.unreadCount ?? 0;

  const updated = {
    id,
    name: resolveChatName(id, incomingName, existing?.name),
    lastMessage:
      typeof chatData.lastMessage === 'string'
        ? chatData.lastMessage
        : existing?.lastMessage ?? '',
    timestamp: Math.max(existing?.timestamp ?? 0, incomingTimestamp),
    unreadCount,
  };

  chatsMap.set(id, updated);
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

/**
 * Agrega un mensaje normalizado (texto o imagen) al historial del chat (máximo 50 recientes) y reordena la actividad.
 */
export function addMessage(chatId, messageData, options = {}) {
  if (!isSupportedChatId(chatId)) {
    return { added: false, message: null, chat: null };
  }

  const type = messageData?.type === 'image' ? 'image' : 'text';
  const text = typeof messageData?.text === 'string' ? messageData.text : '';
  const mediaUrl =
    type === 'image' && typeof messageData?.mediaUrl === 'string'
      ? messageData.mediaUrl
      : null;
  const mimetype =
    type === 'image' && typeof messageData?.mimetype === 'string'
      ? messageData.mimetype
      : type === 'image'
        ? 'image/jpeg'
        : null;

  if (type === 'text' && !text) {
    return { added: false, message: null, chat: null };
  }
  if (type === 'image' && !mediaUrl) {
    return { added: false, message: null, chat: null };
  }

  const fromMe = Boolean(messageData.fromMe);
  const resolvedStatus =
    messageData.status || (fromMe ? 'sent' : undefined);

  const normalizedMessage = {
    id:
      messageData.id ||
      `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    fromMe,
    type,
    text,
    ...(type === 'image' ? { mediaUrl, mimetype } : {}),
    timestamp: normalizeTimestamp(messageData.timestamp),
    ...(resolvedStatus ? { status: resolvedStatus } : {}),
  };

  let list = messagesMap.get(chatId);
  if (!list) {
    list = [];
    messagesMap.set(chatId, list);
  }

  const duplicate = list.find((item) => item.id === normalizedMessage.id);
  if (duplicate) {
    if (resolvedStatus && duplicate.status !== resolvedStatus) {
      duplicate.status = resolvedStatus;
    }
    return {
      added: false,
      message: { ...duplicate },
      chat: chatsMap.get(chatId) ? { ...chatsMap.get(chatId) } : null,
    };
  }

  list.push(normalizedMessage);
  list.sort((a, b) => a.timestamp - b.timestamp);

  if (list.length > MAX_MESSAGES_PER_CHAT) {
    list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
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

  const updatedChat = upsertChat({
    id: chatId,
    name:
      !fromMe && options.pushName
        ? existingChat?.name && existingChat.name !== fallbackNameFromJid(chatId)
          ? existingChat.name
          : options.pushName
        : existingChat?.name,
    lastMessage: formatMessagePreview(latestMessage),
    timestamp: latestMessage.timestamp,
    unreadCount: shouldIncrementUnread
      ? (existingChat?.unreadCount ?? 0) + 1
      : existingChat?.unreadCount ?? 0,
  });

  return {
    added: true,
    message: { ...normalizedMessage },
    chat: updatedChat,
  };
}

/**
 * Actualiza el estado de entrega/lectura de un mensaje en memoria.
 */
export function updateMessageStatus(chatId, messageId, status) {
  if (!isSupportedChatId(chatId) || !messageId || !status) {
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

  target.status = status;
  return { ...target };
}

/**
 * Devuelve la lista de chats activos ordenados por actividad más reciente.
 */
export function getChats() {
  return Array.from(chatsMap.values())
    .map((chat) => ({ ...chat }))
    .sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Devuelve los últimos 50 mensajes almacenados en memoria para un chat.
 */
export function getChatMessages(chatId) {
  if (!isSupportedChatId(chatId)) {
    return [];
  }

  const list = messagesMap.get(chatId);
  return list ? list.map((msg) => ({ ...msg })) : [];
}

/**
 * Reinicia el contador de no leídos en memoria al seleccionar un chat y devuelve las claves pendientes de lectura.
 */
export function markChatAsRead(chatId) {
  const existing = chatsMap.get(chatId);
  const readKeys = unreadKeysMap.get(chatId) || [];
  unreadKeysMap.delete(chatId);

  if (!existing) {
    return { chat: null, readKeys };
  }

  const hadUnread = existing.unreadCount > 0;
  existing.unreadCount = 0;

  return {
    chat: { ...existing },
    hadUnread,
    readKeys,
  };
}

/**
 * Devuelve el estado inicial para sincronizar un navegador recién conectado.
 */
export function getInitialState() {
  return {
    chats: getChats(),
  };
}

/**
 * Limpia completamente la memoria RAM (por ejemplo al cerrar sesión).
 */
export function clearStore() {
  chatsMap.clear();
  messagesMap.clear();
  contactsMap.clear();
  unreadKeysMap.clear();
}
