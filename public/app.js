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
  isCompactViewport: window.innerWidth <= 650,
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

  // En pantalla dividida (<= 650px), oculta la barra lateral al abrir un chat
  if (isCompactViewport()) {
    setSidebarCollapsed(true, { persist: false });
  }
}

const SWIPE_THRESHOLD_PX = 60;
const LEFT_EDGE_ZONE_PX = 45;
const DRAG_LOCK_THRESHOLD_PX = 10;
const COMPACT_BREAKPOINT_PX = 650;
const SIDEBAR_STORAGE_KEY = 'whatsapp_local_sidebar_state';

const gesture = {
  active: false,
  pointerId: null,
  startX: 0,
  startY: 0,
  lastDeltaX: 0,
  wasCollapsed: false,
  sidebarWidth: 320,
  axisLocked: false,
  isDragging: false,
  suppressNextClick: false,
};

function isCompactViewport() {
  return state.isCompactViewport || window.innerWidth <= COMPACT_BREAKPOINT_PX;
}

function saveSidebarPreference(collapsed) {
  try {
    sessionStorage.setItem(
      SIDEBAR_STORAGE_KEY,
      collapsed ? 'collapsed' : 'expanded'
    );
  } catch {
    // Ignorar si sessionStorage no está disponible
  }
}

function loadSidebarPreference() {
  try {
    const saved = sessionStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (saved === 'collapsed' || saved === 'expanded') {
      return saved;
    }
  } catch {
    // Ignorar si sessionStorage no está disponible
  }
  return null;
}

function isSidebarCollapsed() {
  return elements.appContainer.classList.contains('sidebar-collapsed');
}

function setSidebarCollapsed(collapsed, { persist = false } = {}) {
  const nextCollapsed = Boolean(collapsed);
  elements.appContainer.classList.toggle('sidebar-collapsed', nextCollapsed);
  elements.appContainer.classList.remove('edge-hover');
  elements.appContainer.style.removeProperty('--sidebar-drag-x');
  elements.btnToggleSidebar.setAttribute('aria-expanded', String(!nextCollapsed));

  if (persist) {
    saveSidebarPreference(nextCollapsed);
  }
}

function toggleSidebar() {
  setSidebarCollapsed(!isSidebarCollapsed(), { persist: true });
}

function hasActiveTextSelection() {
  const selection = window.getSelection?.();
  return Boolean(selection && selection.toString().trim().length > 0);
}

function getSidebarWidthPx() {
  const measured = elements.sidebarChats.getBoundingClientRect().width;
  if (measured > 40) {
    return measured;
  }
  return Math.min(300, Math.round(window.innerWidth * 0.84)) || 320;
}

function shouldIgnoreSwipeStart(event) {
  if (!elements.qrOverlay.classList.contains('hidden')) {
    return true;
  }
  if (event.pointerType === 'mouse' && event.button !== 0) {
    return true;
  }
  if (hasActiveTextSelection()) {
    return true;
  }

  const target = event.target;
  if (!(target instanceof Element)) {
    return true;
  }
  if (target.closest('input, textarea, button, a, select')) {
    return true;
  }
  // No interferir cuando el usuario arrastra con ratón para seleccionar texto en una burbuja
  if (event.pointerType === 'mouse' && target.closest('.message-bubble')) {
    return true;
  }

  return false;
}

function resetGesture() {
  gesture.active = false;
  gesture.pointerId = null;
  gesture.axisLocked = false;
  gesture.isDragging = false;
  gesture.lastDeltaX = 0;
  elements.appContainer.classList.remove('is-dragging');
  elements.appContainer.style.removeProperty('--sidebar-drag-x');
}

function handlePointerDown(event) {
  if (shouldIgnoreSwipeStart(event)) {
    return;
  }

  const target = event.target;
  const wasCollapsed = isSidebarCollapsed();

  if (wasCollapsed) {
    const nearLeftEdge = event.clientX < LEFT_EDGE_ZONE_PX;
    const onHeader = Boolean(target.closest('.chat-header'));
    if (!nearLeftEdge && !onHeader) {
      return;
    }
  } else {
    const insideWorkspace = Boolean(
      target.closest('#sidebar-chats, #chat-main')
    );
    if (!insideWorkspace) {
      return;
    }
  }

  gesture.active = true;
  gesture.pointerId = event.pointerId;
  gesture.startX = event.clientX;
  gesture.startY = event.clientY;
  gesture.lastDeltaX = 0;
  gesture.wasCollapsed = wasCollapsed;
  gesture.sidebarWidth = getSidebarWidthPx();
  gesture.axisLocked = false;
  gesture.isDragging = false;
}

function handlePointerMove(event) {
  if (!gesture.active) {
    if (event.pointerType === 'mouse' && isSidebarCollapsed()) {
      const nearHintEdge =
        event.clientX >= 0 &&
        event.clientX < 20 &&
        elements.qrOverlay.classList.contains('hidden');
      elements.appContainer.classList.toggle('edge-hover', nearHintEdge);
    }
    return;
  }

  if (event.pointerId !== gesture.pointerId) {
    return;
  }

  if (hasActiveTextSelection()) {
    resetGesture();
    return;
  }

  const deltaX = event.clientX - gesture.startX;
  const deltaY = event.clientY - gesture.startY;

  if (!gesture.axisLocked) {
    if (
      Math.abs(deltaX) < DRAG_LOCK_THRESHOLD_PX &&
      Math.abs(deltaY) < DRAG_LOCK_THRESHOLD_PX
    ) {
      return;
    }

    // Prioriza el scroll vertical natural de mensajes o lista de chats
    if (Math.abs(deltaY) > Math.abs(deltaX)) {
      resetGesture();
      return;
    }

    const validDirection = gesture.wasCollapsed ? deltaX > 0 : deltaX < 0;
    if (!validDirection) {
      resetGesture();
      return;
    }

    gesture.axisLocked = true;
    gesture.isDragging = true;
    elements.appContainer.classList.add('is-dragging');
  }

  gesture.lastDeltaX = deltaX;

  const width = gesture.sidebarWidth;
  const offset = gesture.wasCollapsed
    ? Math.min(0, Math.max(-width, -width + deltaX))
    : Math.min(0, Math.max(-width, deltaX));

  elements.appContainer.style.setProperty('--sidebar-drag-x', `${offset}px`);
}

function handlePointerEnd(event) {
  if (!gesture.active || event.pointerId !== gesture.pointerId) {
    return;
  }

  const { isDragging, wasCollapsed, lastDeltaX } = gesture;
  resetGesture();

  if (!isDragging) {
    return;
  }

  gesture.suppressNextClick = true;
  setTimeout(() => {
    gesture.suppressNextClick = false;
  }, 0);

  if (!wasCollapsed && lastDeltaX < -SWIPE_THRESHOLD_PX) {
    setSidebarCollapsed(true, { persist: true });
  } else if (wasCollapsed && lastDeltaX > SWIPE_THRESHOLD_PX) {
    setSidebarCollapsed(false, { persist: true });
  }
}

function handleGlobalKeydown(event) {
  if (!elements.qrOverlay.classList.contains('hidden')) {
    return;
  }

  const isToggleShortcut =
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    event.key.toLowerCase() === 'b';

  if (isToggleShortcut) {
    event.preventDefault();
    toggleSidebar();
    return;
  }

  if (event.key === 'Escape' && isCompactViewport() && !isSidebarCollapsed()) {
    event.preventDefault();
    setSidebarCollapsed(true, { persist: true });
  }
}

function initResponsiveSidebarBehavior() {
  const savedPreference = loadSidebarPreference();
  if (savedPreference === 'collapsed') {
    setSidebarCollapsed(true, { persist: false });
  } else if (savedPreference === 'expanded') {
    setSidebarCollapsed(false, { persist: false });
  }

  const syncViewportState = (width) => {
    state.isCompactViewport = width <= COMPACT_BREAKPOINT_PX;
  };

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        syncViewportState(entry.contentRect.width);
      }
    });
    observer.observe(document.documentElement);
  } else {
    window.addEventListener('resize', () => {
      syncViewportState(window.innerWidth);
    });
  }
}

/* ===========================
   Eventos de Interfaz (DOM)
   =========================== */
elements.btnToggleSidebar.addEventListener('click', toggleSidebar);
document.addEventListener('keydown', handleGlobalKeydown);
initResponsiveSidebarBehavior();

elements.appContainer.addEventListener('pointerdown', handlePointerDown);
window.addEventListener('pointermove', handlePointerMove, { passive: true });
window.addEventListener('pointerup', handlePointerEnd);
window.addEventListener('pointercancel', handlePointerEnd);

elements.appContainer.addEventListener(
  'click',
  (event) => {
    if (gesture.suppressNextClick) {
      event.preventDefault();
      event.stopPropagation();
    }
  },
  true
);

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
