const socket = io();

const elements = {
  qrOverlay: document.getElementById('qr-overlay'),
  qrImage: document.getElementById('qr-image'),
  qrPlaceholder: document.getElementById('qr-placeholder'),
  connectionStatus: document.getElementById('connection-status'),
  appContainer: document.getElementById('app-container'),
  sidebarChats: document.getElementById('sidebar-chats'),
  chatsCount: document.getElementById('chats-count'),
  chatSearch: document.getElementById('chat-search'),
  chatList: document.getElementById('chat-list'),
  chatListEmpty: document.getElementById('chat-list-empty'),
  btnLogout: document.getElementById('btn-logout'),
  btnToggleSidebar: document.getElementById('btn-toggle-sidebar'),
  activeChatName: document.getElementById('active-chat-name'),
  activeChatSubtitle: document.getElementById('active-chat-subtitle'),
  messagesContainer: document.getElementById('messages-container'),
  messageForm: document.getElementById('message-form'),
  messageInput: document.getElementById('message-input'),
  btnSend: document.getElementById('btn-send'),
};

const state = {
  connected: false,
  chats: [],
  searchQuery: '',
  selectedChatId: null,
  renderedMessageIds: new Set(),
};

function formatTime(timestamp) {
  if (!timestamp) {
    return '';
  }
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getInitials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return '?';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function setQrOverlayVisible(visible) {
  elements.qrOverlay.classList.toggle('hidden', !visible);
  elements.qrOverlay.setAttribute('aria-hidden', String(!visible));
}

function setComposerEnabled(enabled) {
  elements.messageInput.disabled = !enabled;
  elements.btnSend.disabled = !enabled;
}

function getFilteredChats() {
  const query = state.searchQuery.trim().toLowerCase();
  if (!query) {
    return state.chats;
  }

  return state.chats.filter((chat) => {
    const name = (chat.name || '').toLowerCase();
    const preview = (chat.lastMessage || '').toLowerCase();
    const id = (chat.id || '').toLowerCase();
    return name.includes(query) || preview.includes(query) || id.includes(query);
  });
}

function renderChatList() {
  const filtered = getFilteredChats();
  elements.chatsCount.textContent = String(state.chats.length);
  elements.chatList.textContent = '';

  if (filtered.length === 0) {
    elements.chatListEmpty.hidden = false;
    elements.chatListEmpty.textContent = state.searchQuery.trim()
      ? 'No se encontraron chats con esa búsqueda.'
      : 'No hay conversaciones disponibles todavía.';
    return;
  }

  elements.chatListEmpty.hidden = true;

  for (const chat of filtered) {
    const item = document.createElement('li');
    item.className = 'chat-item';
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(chat.id === state.selectedChatId));

    if (chat.id === state.selectedChatId) {
      item.classList.add('active');
    }

    const avatar = document.createElement('div');
    avatar.className = 'chat-avatar';
    avatar.textContent = getInitials(chat.name);

    const body = document.createElement('div');
    body.className = 'chat-item-body';

    const topRow = document.createElement('div');
    topRow.className = 'chat-item-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'chat-item-name';
    nameEl.textContent = chat.name || chat.id;

    const timeEl = document.createElement('span');
    timeEl.className = 'chat-item-time';
    timeEl.textContent = formatTime(chat.timestamp);

    topRow.append(nameEl, timeEl);

    const bottomRow = document.createElement('div');
    bottomRow.className = 'chat-item-bottom';

    const previewEl = document.createElement('span');
    previewEl.className = 'chat-item-preview';
    previewEl.textContent = chat.lastMessage || 'Sin mensajes de texto recientes';

    bottomRow.appendChild(previewEl);

    if (chat.unreadCount > 0) {
      const badge = document.createElement('span');
      badge.className = 'chat-unread-badge';
      badge.textContent = String(chat.unreadCount);
      bottomRow.appendChild(badge);
    }

    body.append(topRow, bottomRow);
    item.append(avatar, body);

    item.addEventListener('click', () => selectChat(chat));
    elements.chatList.appendChild(item);
  }
}

function renderEmptyMessages(text) {
  elements.messagesContainer.textContent = '';
  state.renderedMessageIds.clear();

  const emptyEl = document.createElement('div');
  emptyEl.className = 'messages-empty';
  emptyEl.textContent = text;
  elements.messagesContainer.appendChild(emptyEl);
}

function createMessageElement(msg) {
  const row = document.createElement('div');
  row.className = `message-row ${msg.fromMe ? 'from-me' : 'from-them'}`;

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';

  const textEl = document.createElement('p');
  textEl.className = 'message-text';
  textEl.textContent = msg.text;

  const timeEl = document.createElement('span');
  timeEl.className = 'message-time';
  timeEl.textContent = formatTime(msg.timestamp);

  bubble.append(textEl, timeEl);
  row.appendChild(bubble);
  return row;
}

function scrollMessagesToBottom() {
  elements.messagesContainer.scrollTop = elements.messagesContainer.scrollHeight;
}

function renderMessages(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) {
    renderEmptyMessages('No hay mensajes de texto recientes en este chat.');
    return;
  }

  elements.messagesContainer.textContent = '';
  state.renderedMessageIds.clear();

  for (const msg of messages) {
    if (msg.id) {
      state.renderedMessageIds.add(msg.id);
    }
    elements.messagesContainer.appendChild(createMessageElement(msg));
  }

  scrollMessagesToBottom();
}

function appendMessage(msg) {
  if (!msg || (msg.id && state.renderedMessageIds.has(msg.id))) {
    return;
  }

  const emptyEl = elements.messagesContainer.querySelector('.messages-empty');
  if (emptyEl) {
    emptyEl.remove();
  }

  if (msg.id) {
    state.renderedMessageIds.add(msg.id);
  }

  elements.messagesContainer.appendChild(createMessageElement(msg));
  scrollMessagesToBottom();
}

function clearActiveChat() {
  state.selectedChatId = null;
  elements.activeChatName.textContent = 'Selecciona un chat';
  elements.activeChatSubtitle.textContent = 'Sin conversación activa';
  setComposerEnabled(false);
  renderEmptyMessages(
    'Selecciona una conversación de la lista para ver sus mensajes recientes.'
  );
}

function selectChat(chat) {
  state.selectedChatId = chat.id;
  elements.activeChatName.textContent = chat.name || chat.id;
  elements.activeChatSubtitle.textContent = state.connected
    ? 'Conectado en tiempo real'
    : 'WhatsApp desconectado';
  setComposerEnabled(state.connected);
  renderChatList();
  socket.emit('chat:select', chat.id);
}

function toggleSidebar() {
  const isCollapsed = elements.appContainer.classList.toggle('sidebar-collapsed');
  elements.btnToggleSidebar.setAttribute('aria-expanded', String(!isCollapsed));
}

/* ===========================
   Eventos de Interfaz (DOM)
   =========================== */
elements.btnToggleSidebar.addEventListener('click', toggleSidebar);

elements.chatSearch.addEventListener('input', (event) => {
  state.searchQuery = event.target.value;
  renderChatList();
});

elements.messageForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = elements.messageInput.value.trim();
  if (!state.selectedChatId || !text || !state.connected) {
    return;
  }

  socket.emit('message:send', {
    chatId: state.selectedChatId,
    text,
  });

  elements.messageInput.value = '';
  elements.messageInput.focus();
});

elements.btnLogout.addEventListener('click', () => {
  elements.connectionStatus.textContent =
    'Cerrando sesión y generando nuevo código QR...';
  elements.qrImage.hidden = true;
  elements.qrPlaceholder.hidden = false;
  elements.qrPlaceholder.textContent = 'Generando nuevo código QR...';
  setQrOverlayVisible(true);
  socket.emit('session:logout');
});

/* ===========================
   Eventos de Socket.io (Fase 2)
   =========================== */
socket.on('connect', () => {
  elements.connectionStatus.textContent =
    'Conectado al servidor local. Esperando estado de WhatsApp...';
});

socket.on('disconnect', () => {
  state.connected = false;
  setComposerEnabled(false);
  elements.connectionStatus.textContent =
    'Se perdió la conexión con el servidor local. Reintentando...';
  setQrOverlayVisible(true);
});

socket.on('qr', (qrDataUrl) => {
  state.connected = false;
  setComposerEnabled(false);
  elements.connectionStatus.textContent =
    'Escanea el código QR para vincular tu sesión.';
  elements.qrImage.src = qrDataUrl;
  elements.qrImage.hidden = false;
  elements.qrPlaceholder.hidden = true;
  setQrOverlayVisible(true);
});

socket.on('status', (payload) => {
  const isConnected = Boolean(payload?.connected);
  state.connected = isConnected;

  if (isConnected) {
    setQrOverlayVisible(false);
    elements.qrImage.hidden = true;
    elements.qrPlaceholder.hidden = false;
    if (state.selectedChatId) {
      elements.activeChatSubtitle.textContent = 'Conectado en tiempo real';
      setComposerEnabled(true);
    }
    return;
  }

  setComposerEnabled(false);
  if (state.selectedChatId) {
    elements.activeChatSubtitle.textContent = 'WhatsApp desconectado';
  }

  if (payload?.relinking) {
    elements.connectionStatus.textContent =
      payload.message || 'Cerrando sesión y generando nuevo código QR...';
    elements.qrImage.hidden = true;
    elements.qrPlaceholder.hidden = false;
    elements.qrPlaceholder.textContent = 'Generando nuevo código QR...';
    setQrOverlayVisible(true);
  } else if (payload?.loggedOut) {
    elements.connectionStatus.textContent =
      payload.message || 'Sesión cerrada. Se requiere nueva vinculación.';
    elements.qrImage.hidden = true;
    elements.qrPlaceholder.hidden = false;
    elements.qrPlaceholder.textContent = 'Esperando nuevo código QR...';
    setQrOverlayVisible(true);
  } else {
    elements.connectionStatus.textContent =
      'Desconectado de WhatsApp. Reconectando...';
  }
});

socket.on('chats:init', (incomingChats) => {
  state.chats = Array.isArray(incomingChats) ? incomingChats : [];

  if (
    state.selectedChatId &&
    !state.chats.some((chat) => chat.id === state.selectedChatId)
  ) {
    clearActiveChat();
  }

  renderChatList();
});

socket.on('chat:history', ({ chatId, messages }) => {
  if (chatId !== state.selectedChatId) {
    return;
  }
  renderMessages(messages);
});

socket.on('message:new', ({ chatId, message, chat }) => {
  if (chat) {
    const existingIndex = state.chats.findIndex((c) => c.id === chat.id);
    if (existingIndex >= 0) {
      state.chats[existingIndex] = chat;
    } else {
      state.chats.unshift(chat);
    }
    state.chats.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    renderChatList();
  }

  if (chatId === state.selectedChatId && message) {
    appendMessage(message);
  }
});

socket.on('message:sent', (result) => {
  if (!result?.ok) {
    elements.activeChatSubtitle.textContent = `Error al enviar: ${
      result?.error || 'desconocido'
    }`;
  } else if (state.selectedChatId === result.chatId) {
    elements.activeChatSubtitle.textContent = 'Conectado en tiempo real';
  }
});
