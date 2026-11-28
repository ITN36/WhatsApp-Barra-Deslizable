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
  networkStatusPill: document.getElementById('network-status-pill'),
  networkStatusLabel: document.getElementById('network-status-label'),
  appVersion: document.getElementById('app-version'),
  btnCheckUpdate: document.getElementById('btn-check-update'),
  updateBanner: document.getElementById('update-banner'),
  updateBannerText: document.getElementById('update-banner-text'),
  btnApplyUpdate: document.getElementById('btn-apply-update'),
  btnDismissUpdate: document.getElementById('btn-dismiss-update'),
  messagesContainer: document.getElementById('messages-container'),
  imagePreviewBar: document.getElementById('image-preview-bar'),
  imagePreviewThumb: document.getElementById('image-preview-thumb'),
  imagePreviewName: document.getElementById('image-preview-name'),
  btnCancelImage: document.getElementById('btn-cancel-image'),
  imageFileInput: document.getElementById('image-file-input'),
  btnAttachImage: document.getElementById('btn-attach-image'),
  messageForm: document.getElementById('message-form'),
  messageInput: document.getElementById('message-input'),
  btnSend: document.getElementById('btn-send'),
  imageLightbox: document.getElementById('image-lightbox'),
  btnCloseLightbox: document.getElementById('btn-close-lightbox'),
  lightboxImage: document.getElementById('lightbox-image'),
  lightboxCaption: document.getElementById('lightbox-caption'),
};

const MAX_CLIENT_IMAGE_BYTES = 12 * 1024 * 1024;
const DEFAULT_INPUT_PLACEHOLDER =
  'Escribe un mensaje... (Enter envía, Shift+Enter salto de línea)';

const state = {
  connected: false,
  connectionState: 'connecting',
  chats: [],
  searchQuery: '',
  selectedChatId: null,
  renderedMessageIds: new Set(),
  isCompactViewport: window.innerWidth <= 650,
  manualUpdateCheck: false,
  reloadingAfterUpdate: false,
  updateDismissed: false,
  pendingImage: null,
};

function toSafeText(value, fallback = '') {
  if (typeof value === 'string') {
    return value;
  }
  if (value == null) {
    return fallback;
  }
  return String(value);
}

function isSafeImageDataUrl(value) {
  return typeof value === 'string' && value.startsWith('data:image/');
}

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
  const parts = toSafeText(name).trim().split(/\s+/).filter(Boolean);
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
  if (elements.btnAttachImage) {
    elements.btnAttachImage.disabled = !enabled;
  }
  if (!enabled) {
    clearPendingImage();
  }
}

function clearPendingImage() {
  state.pendingImage = null;
  if (elements.imagePreviewBar) {
    elements.imagePreviewBar.hidden = true;
  }
  if (elements.imagePreviewThumb) {
    elements.imagePreviewThumb.removeAttribute('src');
  }
  if (elements.imageFileInput) {
    elements.imageFileInput.value = '';
  }
  elements.messageInput.placeholder = DEFAULT_INPUT_PLACEHOLDER;
}

function stageImageFile(file) {
  if (!file || !state.selectedChatId || !state.connected) {
    return;
  }
  if (!file.type || !file.type.startsWith('image/')) {
    elements.activeChatSubtitle.textContent = 'Solo se permiten archivos de imagen.';
    return;
  }
  if (file.size > MAX_CLIENT_IMAGE_BYTES) {
    elements.activeChatSubtitle.textContent =
      'La imagen supera el límite de 12 MB.';
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!isSafeImageDataUrl(dataUrl)) {
      return;
    }

    const base64Index = dataUrl.indexOf(',');
    const base64Data = base64Index >= 0 ? dataUrl.slice(base64Index + 1) : '';
    if (!base64Data) {
      return;
    }

    state.pendingImage = {
      dataUrl,
      base64Data,
      mimetype: file.type || 'image/jpeg',
      name: file.name || 'Imagen del portapapeles',
    };

    if (elements.imagePreviewThumb) {
      elements.imagePreviewThumb.src = dataUrl;
    }
    if (elements.imagePreviewName) {
      elements.imagePreviewName.textContent = toSafeText(state.pendingImage.name);
    }
    if (elements.imagePreviewBar) {
      elements.imagePreviewBar.hidden = false;
    }

    elements.messageInput.placeholder =
      'Añade un comentario opcional... (Enter envía la imagen)';
    elements.messageInput.focus();
  };
  reader.readAsDataURL(file);
}

function openImageLightbox(mediaUrl, caption = '') {
  if (!elements.imageLightbox || !isSafeImageDataUrl(mediaUrl)) {
    return;
  }

  elements.lightboxImage.src = mediaUrl;
  const safeCaption = toSafeText(caption).trim();
  if (safeCaption) {
    elements.lightboxCaption.textContent = safeCaption;
    elements.lightboxCaption.hidden = false;
  } else {
    elements.lightboxCaption.textContent = '';
    elements.lightboxCaption.hidden = true;
  }

  elements.imageLightbox.hidden = false;
}

function closeImageLightbox() {
  if (!elements.imageLightbox) {
    return;
  }
  elements.imageLightbox.hidden = true;
  elements.lightboxImage.removeAttribute('src');
  elements.lightboxCaption.textContent = '';
  elements.lightboxCaption.hidden = true;
}

function autoResizeMessageInput() {
  elements.messageInput.style.height = 'auto';
  const nextHeight = Math.min(elements.messageInput.scrollHeight, 120);
  elements.messageInput.style.height = `${Math.max(40, nextHeight)}px`;
}

function updateNetworkStatusPill(connState, customLabel = null) {
  const normalized = connState || 'connecting';
  state.connectionState = normalized;

  const labels = {
    open: 'Conectado',
    connecting: 'Conectando...',
    reconnecting: 'Reconectando...',
    logged_out: 'Sin sesión',
    offline: 'Sin conexión',
  };

  elements.networkStatusPill.className = `network-status-pill state-${normalized}`;
  elements.networkStatusLabel.textContent =
    customLabel || labels[normalized] || 'Conectando...';
}

function getAckDescriptor(status) {
  switch (status) {
    case 'pending':
      return { symbol: '⏳', className: 'ack-pending', title: 'Enviando...' };
    case 'sent':
      return { symbol: '✓', className: 'ack-sent', title: 'Enviado' };
    case 'delivered':
      return { symbol: '✓✓', className: 'ack-delivered', title: 'Entregado' };
    case 'read':
      return { symbol: '✓✓', className: 'ack-read', title: 'Leído' };
    case 'error':
      return { symbol: '!', className: 'ack-error', title: 'Error al enviar' };
    default:
      return { symbol: '✓', className: 'ack-sent', title: 'Enviado' };
  }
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
    if (chat.unreadCount > 0) {
      item.classList.add('has-unread');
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
    nameEl.textContent = toSafeText(chat.name || chat.id);

    const timeEl = document.createElement('span');
    timeEl.className = 'chat-item-time';
    timeEl.textContent = formatTime(chat.timestamp);

    topRow.append(nameEl, timeEl);

    const bottomRow = document.createElement('div');
    bottomRow.className = 'chat-item-bottom';

    const previewEl = document.createElement('span');
    previewEl.className = 'chat-item-preview';
    previewEl.textContent =
      toSafeText(chat.lastMessage) || 'Sin mensajes de texto recientes';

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
  if (msg.id) {
    row.dataset.messageId = msg.id;
  }

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';

  const isImage = msg.type === 'image' && isSafeImageDataUrl(msg.mediaUrl);
  const safeText = toSafeText(msg.text);

  if (isImage) {
    bubble.classList.add('has-media');
    const imgEl = document.createElement('img');
    imgEl.className = 'message-image';
    imgEl.src = msg.mediaUrl;
    imgEl.alt = safeText || 'Imagen de WhatsApp';
    imgEl.loading = 'lazy';
    imgEl.addEventListener('click', () => {
      openImageLightbox(msg.mediaUrl, safeText);
    });
    bubble.appendChild(imgEl);
  }

  if (!isImage || safeText.trim().length > 0) {
    const textEl = document.createElement('p');
    textEl.className = 'message-text';
    textEl.textContent = safeText;
    bubble.appendChild(textEl);
  }

  const metaEl = document.createElement('div');
  metaEl.className = 'message-meta';

  const timeEl = document.createElement('span');
  timeEl.className = 'message-time';
  timeEl.textContent = formatTime(msg.timestamp);
  metaEl.appendChild(timeEl);

  if (msg.fromMe) {
    const ack = getAckDescriptor(msg.status || 'sent');
    const ackEl = document.createElement('span');
    ackEl.className = `message-ack ${ack.className}`;
    ackEl.textContent = ack.symbol;
    ackEl.title = ack.title;
    metaEl.appendChild(ackEl);
  }

  bubble.appendChild(metaEl);
  row.appendChild(bubble);
  return row;
}

function findMessageRowByIds(ids = []) {
  const targets = new Set(ids.filter(Boolean).map((id) => String(id)));
  if (targets.size === 0) {
    return null;
  }
  for (const child of elements.messagesContainer.children) {
    if (
      child.classList.contains('message-row') &&
      targets.has(child.dataset.messageId)
    ) {
      return child;
    }
  }
  return null;
}

function updateRenderedMessageAck(targetId, realMessageId, status) {
  const row = findMessageRowByIds([targetId, realMessageId]);
  if (!row) {
    return;
  }

  if (realMessageId) {
    row.dataset.messageId = realMessageId;
    state.renderedMessageIds.add(realMessageId);
  }

  const ackEl = row.querySelector('.message-ack');
  if (ackEl) {
    const ack = getAckDescriptor(status);
    ackEl.className = `message-ack ${ack.className}`;
    ackEl.textContent = ack.symbol;
    ackEl.title = ack.title;
  }
}

function scrollMessagesToBottom(smooth = true) {
  const container = elements.messagesContainer;
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({
      top: container.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  } else {
    container.scrollTop = container.scrollHeight;
  }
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

  scrollMessagesToBottom(true);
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
  scrollMessagesToBottom(true);
}

function clearActiveChat({ notifyServer = true } = {}) {
  const hadActiveChat = Boolean(state.selectedChatId);
  state.selectedChatId = null;

  if (notifyServer && hadActiveChat) {
    socket.emit('chat:select', null);
  }

  elements.activeChatName.textContent = 'Selecciona un chat';
  elements.activeChatSubtitle.textContent = 'Sin conversación activa';
  elements.messageInput.value = '';
  autoResizeMessageInput();
  setComposerEnabled(false);
  renderChatList();
  renderEmptyMessages('Selecciona un chat para comenzar');
}

function selectChat(chat) {
  if (state.selectedChatId !== chat.id) {
    clearPendingImage();
  }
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
  if (!elements.qrOverlay.classList.contains('hidden') || isImageLightboxOpen()) {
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

function isImageLightboxOpen() {
  return Boolean(elements.imageLightbox && !elements.imageLightbox.hidden);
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

  if (event.key === 'Escape') {
    if (isImageLightboxOpen()) {
      event.preventDefault();
      closeImageLightbox();
      return;
    }

    if (state.selectedChatId) {
      event.preventDefault();
      clearActiveChat({ notifyServer: true });
      if (isCompactViewport()) {
        setSidebarCollapsed(false, { persist: false });
      }
      return;
    }

    if (isCompactViewport() && !isSidebarCollapsed()) {
      event.preventDefault();
      setSidebarCollapsed(true, { persist: true });
    }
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

function submitMessage() {
  const text = elements.messageInput.value.trim();
  if (!state.selectedChatId || !state.connected) {
    return;
  }

  if (state.pendingImage) {
    const pending = state.pendingImage;
    const clientTempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    appendMessage({
      id: clientTempId,
      fromMe: true,
      type: 'image',
      text,
      mediaUrl: pending.dataUrl,
      mimetype: pending.mimetype,
      timestamp: Date.now(),
      status: 'pending',
    });

    socket.emit('message:send-image', {
      chatId: state.selectedChatId,
      base64Data: pending.base64Data,
      mimetype: pending.mimetype,
      caption: text,
      clientTempId,
    });

    clearPendingImage();
    elements.messageInput.value = '';
    autoResizeMessageInput();
    elements.messageInput.focus();
    return;
  }

  if (!text) {
    return;
  }

  const clientTempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  appendMessage({
    id: clientTempId,
    fromMe: true,
    type: 'text',
    text,
    timestamp: Date.now(),
    status: 'pending',
  });

  socket.emit('message:send', {
    chatId: state.selectedChatId,
    text,
    clientTempId,
  });

  elements.messageInput.value = '';
  autoResizeMessageInput();
  elements.messageInput.focus();
}

elements.btnAttachImage?.addEventListener('click', () => {
  if (!state.selectedChatId || !state.connected) {
    return;
  }
  elements.imageFileInput?.click();
});

elements.imageFileInput?.addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) {
    stageImageFile(file);
  }
  event.target.value = '';
});

elements.btnCancelImage?.addEventListener('click', () => {
  clearPendingImage();
  elements.messageInput.focus();
});

elements.messageInput.addEventListener('paste', (event) => {
  const items = event.clipboardData?.items;
  if (!items || !state.selectedChatId || !state.connected) {
    return;
  }

  for (const item of items) {
    if (item.type && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        event.preventDefault();
        stageImageFile(file);
        return;
      }
    }
  }
});

elements.btnCloseLightbox?.addEventListener('click', closeImageLightbox);

elements.imageLightbox?.addEventListener('click', (event) => {
  if (event.target === elements.imageLightbox) {
    closeImageLightbox();
  }
});

elements.messageInput.addEventListener('input', autoResizeMessageInput);

elements.messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submitMessage();
  }
});

elements.messageForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitMessage();
});

elements.btnLogout.addEventListener('click', () => {
  const confirmed = window.confirm(
    '¿Cerrar sesión y desvincular este navegador?'
  );
  if (!confirmed) {
    return;
  }

  updateNetworkStatusPill('logged_out', 'Cerrando sesión...');
  elements.connectionStatus.textContent =
    'Cerrando sesión y generando nuevo código QR...';
  elements.qrImage.hidden = true;
  elements.qrPlaceholder.hidden = false;
  elements.qrPlaceholder.textContent = 'Generando nuevo código QR...';
  setQrOverlayVisible(true);
  socket.emit('session:logout');
});

elements.btnCheckUpdate?.addEventListener('click', () => {
  state.manualUpdateCheck = true;
  state.updateDismissed = false;
  elements.btnCheckUpdate.disabled = true;
  elements.btnCheckUpdate.textContent = 'Buscando...';
  socket.emit('update:check');
});

elements.btnApplyUpdate?.addEventListener('click', () => {
  elements.btnApplyUpdate.disabled = true;
  elements.btnApplyUpdate.textContent = 'Actualizando...';
  if (elements.btnDismissUpdate) {
    elements.btnDismissUpdate.hidden = true;
  }
  socket.emit('update:apply');
});

elements.btnDismissUpdate?.addEventListener('click', () => {
  state.updateDismissed = true;
  if (elements.updateBanner) {
    elements.updateBanner.hidden = true;
  }
});

/* ===========================
   Eventos de Socket.io
   =========================== */
function syncChatListFromServer(incomingChats) {
  state.chats = Array.isArray(incomingChats) ? incomingChats : [];

  if (
    state.selectedChatId &&
    !state.chats.some((chat) => chat.id === state.selectedChatId)
  ) {
    clearActiveChat();
  }

  renderChatList();
}

socket.on('connect', () => {
  if (state.reloadingAfterUpdate) {
    window.location.reload();
    return;
  }
  updateNetworkStatusPill('connecting', 'Conectando...');
  elements.connectionStatus.textContent =
    'Conectado al servidor local. Esperando estado de WhatsApp...';
});

socket.on('update:status', (payload) => {
  if (!payload) {
    return;
  }

  if (payload.currentVersion && elements.appVersion) {
    elements.appVersion.textContent = `v${toSafeText(payload.currentVersion)}`;
  }

  const stage = payload.stage;

  if (stage === 'available' && !state.updateDismissed && elements.updateBanner) {
    elements.updateBannerText.textContent = `Nueva versión v${toSafeText(
      payload.latestVersion
    )} disponible`;
    elements.btnApplyUpdate.disabled = false;
    elements.btnApplyUpdate.textContent = 'Actualizar';
    if (elements.btnDismissUpdate) {
      elements.btnDismissUpdate.hidden = false;
    }
    elements.updateBanner.hidden = false;
    if (elements.btnCheckUpdate) {
      elements.btnCheckUpdate.disabled = false;
      elements.btnCheckUpdate.textContent = 'Buscar actualizaciones';
    }
    state.manualUpdateCheck = false;
    return;
  }

  if (stage === 'up_to_date') {
    if (elements.updateBanner && !state.reloadingAfterUpdate) {
      elements.updateBanner.hidden = true;
    }
    if (state.manualUpdateCheck && elements.btnCheckUpdate) {
      elements.btnCheckUpdate.disabled = false;
      elements.btnCheckUpdate.textContent = 'Al día ✓';
      setTimeout(() => {
        if (elements.btnCheckUpdate) {
          elements.btnCheckUpdate.textContent = 'Buscar actualizaciones';
        }
      }, 3000);
    }
    state.manualUpdateCheck = false;
    return;
  }

  if (
    stage === 'downloading' ||
    stage === 'extracting' ||
    stage === 'installing_files' ||
    stage === 'installing_deps'
  ) {
    if (elements.updateBanner) {
      elements.updateBanner.hidden = false;
      elements.updateBannerText.textContent = toSafeText(
        payload.message,
        'Actualizando aplicación...'
      );
      elements.btnApplyUpdate.disabled = true;
      elements.btnApplyUpdate.textContent = 'Actualizando...';
      if (elements.btnDismissUpdate) {
        elements.btnDismissUpdate.hidden = true;
      }
    }
    return;
  }

  if (stage === 'restarting') {
    state.reloadingAfterUpdate = true;
    if (elements.updateBanner) {
      elements.updateBanner.hidden = false;
      elements.updateBannerText.textContent = toSafeText(
        payload.message,
        'Reiniciando para aplicar la nueva versión...'
      );
      elements.btnApplyUpdate.disabled = true;
      elements.btnApplyUpdate.textContent = 'Reiniciando...';
    }
    return;
  }

  if (stage === 'error') {
    if (elements.updateBanner) {
      elements.updateBanner.hidden = false;
      elements.updateBannerText.textContent = `Error al actualizar: ${toSafeText(
        payload.error,
        'intenta de nuevo'
      )}`;
      elements.btnApplyUpdate.disabled = false;
      elements.btnApplyUpdate.textContent = 'Reintentar';
      if (elements.btnDismissUpdate) {
        elements.btnDismissUpdate.hidden = false;
      }
    }
    if (elements.btnCheckUpdate) {
      elements.btnCheckUpdate.disabled = false;
      elements.btnCheckUpdate.textContent = 'Buscar actualizaciones';
    }
    state.manualUpdateCheck = false;
  }
});

socket.on('disconnect', () => {
  state.connected = false;
  setComposerEnabled(false);
  updateNetworkStatusPill('reconnecting', 'Reconectando...');
  elements.connectionStatus.textContent =
    'Se perdió la conexión con el servidor local. Reintentando...';
});

socket.on('connection:state', (payload) => {
  const connState = payload?.state || 'connecting';
  state.connected = connState === 'open';

  if (connState === 'open') {
    updateNetworkStatusPill('open', 'Conectado');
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

  if (connState === 'reconnecting') {
    const secs = payload?.delayMs ? Math.round(payload.delayMs / 1000) : null;
    updateNetworkStatusPill(
      'reconnecting',
      secs ? `Reconectando (${secs}s)...` : 'Reconectando...'
    );
    if (state.selectedChatId) {
      elements.activeChatSubtitle.textContent = 'Reconectando con WhatsApp...';
    }
    elements.connectionStatus.textContent =
      'Conexión perdida. Reintentando automáticamente...';
    return;
  }

  if (connState === 'logged_out') {
    updateNetworkStatusPill('logged_out', 'Sin sesión');
    clearActiveChat();
    elements.connectionStatus.textContent =
      payload?.message || 'Sesión cerrada. Se requiere nueva vinculación.';
    elements.qrImage.hidden = true;
    elements.qrPlaceholder.hidden = false;
    elements.qrPlaceholder.textContent = payload?.relinking
      ? 'Generando nuevo código QR...'
      : 'Esperando nuevo código QR...';
    setQrOverlayVisible(true);
    return;
  }

  updateNetworkStatusPill('connecting', 'Conectando...');
});

socket.on('qr', (qrDataUrl) => {
  if (!isSafeImageDataUrl(qrDataUrl)) {
    return;
  }
  state.connected = false;
  setComposerEnabled(false);
  updateNetworkStatusPill('connecting', 'Esperando QR');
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
    updateNetworkStatusPill('open', 'Conectado');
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
    elements.activeChatSubtitle.textContent = payload?.reconnecting
      ? 'Reconectando con WhatsApp...'
      : 'WhatsApp desconectado';
  }

  if (payload?.relinking) {
    updateNetworkStatusPill('logged_out', 'Sin sesión');
    elements.connectionStatus.textContent =
      payload.message || 'Cerrando sesión y generando nuevo código QR...';
    elements.qrImage.hidden = true;
    elements.qrPlaceholder.hidden = false;
    elements.qrPlaceholder.textContent = 'Generando nuevo código QR...';
    setQrOverlayVisible(true);
  } else if (payload?.loggedOut) {
    updateNetworkStatusPill('logged_out', 'Sin sesión');
    elements.connectionStatus.textContent =
      payload.message || 'Sesión cerrada. Se requiere nueva vinculación.';
    elements.qrImage.hidden = true;
    elements.qrPlaceholder.hidden = false;
    elements.qrPlaceholder.textContent = 'Esperando nuevo código QR...';
    setQrOverlayVisible(true);
  } else if (payload?.reconnecting) {
    updateNetworkStatusPill('reconnecting', 'Reconectando...');
  }
});

socket.on('chats:init', syncChatListFromServer);
socket.on('chats:update', syncChatListFromServer);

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

socket.on('message:ack', (result) => {
  if (!result) {
    return;
  }

  if (result.chatId === state.selectedChatId) {
    updateRenderedMessageAck(
      result.clientTempId,
      result.messageId || result.message?.id,
      result.ok === false ? 'error' : result.status || 'sent'
    );
  }

  if (result.ok === false) {
    elements.activeChatSubtitle.textContent = `Error al enviar: ${
      result.error || 'desconocido'
    }`;
  } else if (state.selectedChatId === result.chatId) {
    elements.activeChatSubtitle.textContent = 'Conectado en tiempo real';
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
