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
  chatListWrapper: document.querySelector('.chat-list-wrapper'),
  chatList: document.getElementById('chat-list'),
  chatListEmpty: document.getElementById('chat-list-empty'),
  btnToggleSound: document.getElementById('btn-toggle-sound'),
  btnRestartConnection: document.getElementById('btn-restart-connection'),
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
  btnToggleReleaseNotes: document.getElementById('btn-toggle-release-notes'),
  updateBannerNotes: document.getElementById('update-banner-notes'),
  btnApplyUpdate: document.getElementById('btn-apply-update'),
  btnDismissUpdate: document.getElementById('btn-dismiss-update'),
  chatMain: document.getElementById('chat-main'),
  dropZoneOverlay: document.getElementById('drop-zone-overlay'),
  messagesContainer: document.getElementById('messages-container'),
  replyPreviewBar: document.getElementById('reply-preview-bar'),
  replyPreviewSender: document.getElementById('reply-preview-sender'),
  replyPreviewText: document.getElementById('reply-preview-text'),
  btnCancelReply: document.getElementById('btn-cancel-reply'),
  imagePreviewBar: document.getElementById('image-preview-bar'),
  imagePreviewThumb: document.getElementById('image-preview-thumb'),
  videoPreviewThumb: document.getElementById('video-preview-thumb'),
  imagePreviewName: document.getElementById('image-preview-name'),
  btnCancelImage: document.getElementById('btn-cancel-image'),
  imageFileInput: document.getElementById('image-file-input'),
  btnAttachImage: document.getElementById('btn-attach-image'),
  messageForm: document.getElementById('message-form'),
  messageInput: document.getElementById('message-input'),
  btnRecordAudio: document.getElementById('btn-record-audio'),
  btnSend: document.getElementById('btn-send'),
  voiceRecordingBar: document.getElementById('voice-recording-bar'),
  recordingTimer: document.getElementById('recording-timer'),
  btnCancelRecording: document.getElementById('btn-cancel-recording'),
  btnSendRecording: document.getElementById('btn-send-recording'),
  imageLightbox: document.getElementById('image-lightbox'),
  lightboxCounter: document.getElementById('lightbox-counter'),
  btnLightboxZoomOut: document.getElementById('btn-lightbox-zoom-out'),
  btnLightboxZoomReset: document.getElementById('btn-lightbox-zoom-reset'),
  btnLightboxZoomIn: document.getElementById('btn-lightbox-zoom-in'),
  btnLightboxPrev: document.getElementById('btn-lightbox-prev'),
  btnLightboxNext: document.getElementById('btn-lightbox-next'),
  btnCloseLightbox: document.getElementById('btn-close-lightbox'),
  lightboxStage: document.getElementById('lightbox-stage'),
  lightboxImage: document.getElementById('lightbox-image'),
  lightboxCaption: document.getElementById('lightbox-caption'),
};

const MAX_CLIENT_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_CLIENT_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_CLIENT_VIDEO_BYTES = 45 * 1024 * 1024;
const AUDIO_SEND_TIMEOUT_MS = 20000;
const ALBUM_GROUP_WINDOW_MS = 30000;
const CHATS_PAGE_SIZE = 15;
const SENDER_PALETTE = [
  '#53bdeb',
  '#00d9a6',
  '#ffb84d',
  '#ff7eb3',
  '#b48eff',
  '#6ee7b7',
  '#fda4af',
  '#fcd34d',
  '#7dd3fc',
  '#f472b6',
];
const LIGHTBOX_ZOOM_MIN = 1;
const LIGHTBOX_ZOOM_MAX = 4;
const LIGHTBOX_ZOOM_STEP = 0.25;
const LIGHTBOX_ZOOM_DBLCLICK = 2.5;
const DEFAULT_INPUT_PLACEHOLDER =
  'Escribe un mensaje... (Enter envía, Shift+Enter salto de línea)';

const lightboxZoom = {
  scale: LIGHTBOX_ZOOM_MIN,
  translateX: 0,
  translateY: 0,
  isPanning: false,
  pointerId: null,
  startX: 0,
  startY: 0,
  originX: 0,
  originY: 0,
  suppressBackdropClick: false,
};

const state = {
  connected: false,
  connectionState: 'connecting',
  chats: [],
  totalChats: 0,
  hasMoreChats: false,
  isLoadingMoreChats: false,
  searchQuery: '',
  searchResults: null,
  searchTimer: null,
  selectedChatId: null,
  activeMessages: [],
  renderedMessageIds: new Set(),
  loadedMessagesCount: 0,
  hasMoreMessages: false,
  isLoadingMoreMessages: false,
  syncFallbackTimer: null,
  isCompactViewport: window.innerWidth <= 650,
  manualUpdateCheck: false,
  reloadingAfterUpdate: false,
  updateDismissed: false,
  showingInstalledNotesVersion: null,
  replyingTo: null,
  pendingImage: null,
  pendingVideo: null,
  chatImages: [],
  currentImageIndex: -1,
  lightboxRetriedIds: new Set(),
  dragCounter: 0,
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

const LOCAL_MEDIA_URL_RE = /^(?:https?:\/\/[^/]+)?\/media-cache\/[A-Za-z0-9_.-]+$/;

function isLocalMediaCacheUrl(value) {
  return typeof value === 'string' && LOCAL_MEDIA_URL_RE.test(value);
}

function isSafeImageDataUrl(value) {
  return (
    typeof value === 'string' &&
    (value.startsWith('data:image/') ||
      (isLocalMediaCacheUrl(value) &&
        /\.(jpe?g|png|webp|gif|bin)$/i.test(value)))
  );
}

function isSafeAudioDataUrl(value) {
  return (
    typeof value === 'string' &&
    (value.startsWith('data:audio/') ||
      (isLocalMediaCacheUrl(value) &&
        /\.(ogg|webm|mp3|m4a|aac|wav|bin|opus)$/i.test(value)))
  );
}

function isSafeVideoDataUrl(value) {
  return (
    typeof value === 'string' &&
    (value.startsWith('data:video/') ||
      (isLocalMediaCacheUrl(value) &&
        /\.(mp4|webm|mov|3gp|mkv|bin)$/i.test(value)))
  );
}

function formatDuration(totalSeconds = 0) {
  const safeSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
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
  if (elements.btnRecordAudio) {
    elements.btnRecordAudio.disabled = !enabled;
  }
  if (!enabled) {
    clearPendingImage();
    clearReplyingTo();
    resetDropZone();
    finishVoiceRecording('cancel');
  }
}

function hasDraggedFiles(dataTransfer) {
  return Array.from(dataTransfer?.types || []).includes('Files');
}

function canAcceptDroppedImage() {
  return Boolean(
    state.selectedChatId &&
      state.connected &&
      !isImageLightboxOpen() &&
      elements.qrOverlay?.classList.contains('hidden')
  );
}

function setDropZoneVisible(visible) {
  if (!elements.dropZoneOverlay) {
    return;
  }
  const show = Boolean(visible);
  elements.dropZoneOverlay.hidden = !show;
  elements.dropZoneOverlay.classList.toggle('is-visible', show);
  elements.dropZoneOverlay.setAttribute('aria-hidden', String(!show));
}

function getReplyPreviewText(msg) {
  if (!msg) {
    return '💬 Mensaje';
  }
  const realText = toSafeText(msg.text || '').trim();
  if (realText) {
    return realText;
  }
  if (msg.type === 'image') return '📷 Imagen';
  if (msg.type === 'video') return '🎥 Video';
  if (msg.type === 'audio') return msg.ptt ? '🎤 Nota de voz' : '🎵 Audio';
  return '💬 Mensaje';
}

function setReplyingTo(msg) {
  if (!msg?.id || !state.selectedChatId || !state.connected) {
    return;
  }
  const senderName = msg.fromMe
    ? 'Tú'
    : state.selectedChatId.endsWith('@g.us')
      ? resolveMessageSenderDisplayName(msg)
      : toSafeText(elements.activeChatName?.textContent || '').trim() || 'Contacto';

  state.replyingTo = {
    id: msg.id,
    senderName,
    text: getReplyPreviewText(msg),
    type: msg.type || 'text',
  };

  if (elements.replyPreviewSender) {
    elements.replyPreviewSender.textContent = senderName;
  }
  if (elements.replyPreviewText) {
    elements.replyPreviewText.textContent = state.replyingTo.text;
  }
  if (elements.replyPreviewBar) {
    elements.replyPreviewBar.hidden = false;
  }
  elements.messageInput?.focus();
}

function clearReplyingTo() {
  state.replyingTo = null;
  if (elements.replyPreviewBar) {
    elements.replyPreviewBar.hidden = true;
  }
  if (elements.replyPreviewSender) {
    elements.replyPreviewSender.textContent = '';
  }
  if (elements.replyPreviewText) {
    elements.replyPreviewText.textContent = '';
  }
}

function resetDropZone() {
  state.dragCounter = 0;
  setDropZoneVisible(false);
}

function clearPendingImage() {
  state.pendingImage = null;
  state.pendingVideo = null;
  if (elements.imagePreviewBar) {
    elements.imagePreviewBar.hidden = true;
  }
  if (elements.imagePreviewThumb) {
    elements.imagePreviewThumb.removeAttribute('src');
    elements.imagePreviewThumb.hidden = false;
  }
  if (elements.videoPreviewThumb) {
    elements.videoPreviewThumb.pause();
    elements.videoPreviewThumb.removeAttribute('src');
    elements.videoPreviewThumb.load();
    elements.videoPreviewThumb.hidden = true;
  }
  if (elements.imageFileInput) {
    elements.imageFileInput.value = '';
  }
  elements.messageInput.placeholder = DEFAULT_INPUT_PLACEHOLDER;
}

function stageVideoFile(file) {
  if (!file || !state.selectedChatId || !state.connected) {
    return;
  }
  if (file.size > MAX_CLIENT_VIDEO_BYTES) {
    const notice = 'El video supera el límite máximo permitido de 45 MB.';
    elements.activeChatSubtitle.textContent = notice;
    alert(notice);
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!isSafeVideoDataUrl(dataUrl)) {
      elements.activeChatSubtitle.textContent = 'Formato de video no compatible.';
      return;
    }

    const base64Index = dataUrl.indexOf(',');
    const base64Data = base64Index >= 0 ? dataUrl.slice(base64Index + 1) : '';
    if (!base64Data) {
      return;
    }

    clearPendingImage();
    state.pendingVideo = {
      dataUrl,
      base64Data,
      mimetype: file.type || 'video/mp4',
      name: file.name || 'video.mp4',
    };

    if (elements.imagePreviewThumb) {
      elements.imagePreviewThumb.hidden = true;
      elements.imagePreviewThumb.removeAttribute('src');
    }
    if (elements.videoPreviewThumb) {
      elements.videoPreviewThumb.hidden = false;
      elements.videoPreviewThumb.src = dataUrl;
    }
    if (elements.imagePreviewName) {
      elements.imagePreviewName.textContent = `🎥 ${toSafeText(state.pendingVideo.name)}`;
    }
    if (elements.imagePreviewBar) {
      elements.imagePreviewBar.hidden = false;
    }

    elements.messageInput.placeholder =
      'Añade un comentario opcional... (Enter envía el video)';
    elements.messageInput.focus();
  };
  reader.readAsDataURL(file);
}

function stageImageFile(file) {
  if (!file || !state.selectedChatId || !state.connected) {
    return;
  }
  if (file.type && file.type.startsWith('video/')) {
    stageVideoFile(file);
    return;
  }
  if (!file.type || !file.type.startsWith('image/')) {
    elements.activeChatSubtitle.textContent =
      'Solo se permiten archivos de imagen o video.';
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

    clearPendingImage();
    state.pendingImage = {
      dataUrl,
      base64Data,
      mimetype: file.type || 'image/jpeg',
      name: file.name || 'Imagen del portapapeles',
    };

    if (elements.videoPreviewThumb) {
      elements.videoPreviewThumb.hidden = true;
    }
    if (elements.imagePreviewThumb) {
      elements.imagePreviewThumb.hidden = false;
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

function getRealCaption(text) {
  const safe = toSafeText(text);
  const trimmed = safe.trim();
  return trimmed && trimmed !== '📷 Imagen' && trimmed !== '🎥 Video' ? safe : '';
}

function sortMessagesChronologically(messages = []) {
  return messages
    .map((msg, index) => ({ msg, index }))
    .sort((a, b) => {
      const timeDiff =
        (Number(a.msg?.timestamp) || 0) - (Number(b.msg?.timestamp) || 0);
      if (timeDiff !== 0) {
        return timeDiff;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.msg);
}

function collectChatImages() {
  const images = [];

  if (state.activeMessages.length > 0) {
    const orderedMessages = sortMessagesChronologically(state.activeMessages);
    const seenIds = new Set();

    for (const msg of orderedMessages) {
      if (msg?.type !== 'image' || !isSafeImageDataUrl(msg.mediaUrl)) {
        continue;
      }
      if (msg.id) {
        if (seenIds.has(msg.id)) {
          continue;
        }
        seenIds.add(msg.id);
      }
      images.push({
        messageId: msg.id || null,
        mediaUrl: msg.mediaUrl,
        caption: getRealCaption(msg.text),
        isThumbnail: Boolean(msg.isThumbnail),
        timestamp: Number(msg.timestamp) || 0,
      });
    }
    return images;
  }

  const imgElements = elements.messagesContainer.querySelectorAll('.message-image');
  for (const imgEl of imgElements) {
    if (!isSafeImageDataUrl(imgEl.src)) {
      continue;
    }
    const rowEl = imgEl.closest('.message-row');
    const ownerEl = imgEl.closest('[data-message-id]') || rowEl;
    const captionEl = rowEl?.querySelector('.message-text');
    images.push({
      messageId: imgEl.dataset.messageId || ownerEl?.dataset?.messageId || null,
      mediaUrl: imgEl.src,
      caption: captionEl ? captionEl.textContent || '' : '',
      isThumbnail: imgEl.classList.contains('is-thumbnail'),
      timestamp: 0,
    });
  }
  return images;
}

function syncLightboxGallery() {
  const images = collectChatImages();

  if (!isImageLightboxOpen()) {
    state.chatImages = images;
    state.currentImageIndex = -1;
    return;
  }

  const activeSlide = state.chatImages[state.currentImageIndex] || null;
  const activeId = activeSlide?.messageId || null;
  const activeUrl = activeSlide?.mediaUrl || null;

  if (images.length === 0) {
    closeImageLightbox();
    return;
  }

  let matchedIndex = -1;
  if (activeId) {
    matchedIndex = images.findIndex((item) => item.messageId === activeId);
  }
  if (matchedIndex < 0 && activeUrl) {
    matchedIndex = images.findIndex((item) => item.mediaUrl === activeUrl);
  }

  state.chatImages = images;
  state.currentImageIndex =
    matchedIndex >= 0
      ? matchedIndex
      : Math.min(Math.max(state.currentImageIndex, 0), images.length - 1);

  renderCurrentLightboxSlide();
}

function renderCurrentLightboxSlide() {
  const total = state.chatImages.length;
  if (total === 0 || state.currentImageIndex < 0 || state.currentImageIndex >= total) {
    closeImageLightbox();
    return;
  }

  const slide = state.chatImages[state.currentImageIndex];
  if (elements.lightboxImage.src !== slide.mediaUrl) {
    elements.lightboxImage.src = slide.mediaUrl;
  }
  elements.lightboxImage.alt = slide.caption || 'Imagen ampliada';

  const safeCaption = toSafeText(slide.caption).trim();
  if (safeCaption) {
    elements.lightboxCaption.textContent = safeCaption;
    elements.lightboxCaption.hidden = false;
  } else {
    elements.lightboxCaption.textContent = '';
    elements.lightboxCaption.hidden = true;
  }

  if (elements.lightboxCounter) {
    elements.lightboxCounter.textContent = `${state.currentImageIndex + 1} / ${total}`;
  }

  const showNav = total > 1;
  if (elements.btnLightboxPrev) {
    elements.btnLightboxPrev.hidden = !showNav;
    elements.btnLightboxPrev.disabled = state.currentImageIndex <= 0;
  }
  if (elements.btnLightboxNext) {
    elements.btnLightboxNext.hidden = !showNav;
    elements.btnLightboxNext.disabled = state.currentImageIndex >= total - 1;
  }

  // Si la imagen abierta todavía es miniatura, solicita hidratación HD en tiempo real
  if (
    slide.isThumbnail &&
    slide.messageId &&
    state.selectedChatId &&
    !state.lightboxRetriedIds.has(slide.messageId)
  ) {
    state.lightboxRetriedIds.add(slide.messageId);
    socket.emit('media:retry', {
      chatId: state.selectedChatId,
      messageId: slide.messageId,
    });
  }
}

function clampLightboxPan(x, y, scale) {
  if (scale <= LIGHTBOX_ZOOM_MIN || !elements.lightboxImage) {
    return { x: 0, y: 0 };
  }

  const imgWidth = elements.lightboxImage.offsetWidth || 0;
  const imgHeight = elements.lightboxImage.offsetHeight || 0;
  const stageWidth = elements.lightboxStage?.clientWidth || imgWidth;
  const stageHeight = elements.lightboxStage?.clientHeight || imgHeight;

  const maxX = Math.max(0, (imgWidth * scale - stageWidth) / 2);
  const maxY = Math.max(0, (imgHeight * scale - stageHeight) / 2);

  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

function applyLightboxTransform() {
  if (!elements.lightboxImage) {
    return;
  }

  const { scale, translateX, translateY, isPanning } = lightboxZoom;
  elements.lightboxImage.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
  elements.lightboxImage.classList.toggle('is-zoomed', scale > LIGHTBOX_ZOOM_MIN);
  elements.lightboxImage.classList.toggle('is-panning', isPanning);

  const percent = Math.round(scale * 100);
  if (elements.btnLightboxZoomReset) {
    elements.btnLightboxZoomReset.textContent = `${percent}%`;
    elements.btnLightboxZoomReset.disabled =
      scale <= LIGHTBOX_ZOOM_MIN && translateX === 0 && translateY === 0;
  }
  if (elements.btnLightboxZoomOut) {
    elements.btnLightboxZoomOut.disabled = scale <= LIGHTBOX_ZOOM_MIN;
  }
  if (elements.btnLightboxZoomIn) {
    elements.btnLightboxZoomIn.disabled = scale >= LIGHTBOX_ZOOM_MAX;
  }
}

function resetLightboxZoom() {
  lightboxZoom.scale = LIGHTBOX_ZOOM_MIN;
  lightboxZoom.translateX = 0;
  lightboxZoom.translateY = 0;
  lightboxZoom.isPanning = false;
  lightboxZoom.pointerId = null;
  lightboxZoom.suppressBackdropClick = false;
  applyLightboxTransform();
}

function setLightboxScale(targetScale) {
  const clampedScale = Math.round(
    Math.min(LIGHTBOX_ZOOM_MAX, Math.max(LIGHTBOX_ZOOM_MIN, targetScale)) * 100
  ) / 100;

  lightboxZoom.scale = clampedScale;
  if (clampedScale <= LIGHTBOX_ZOOM_MIN) {
    lightboxZoom.translateX = 0;
    lightboxZoom.translateY = 0;
  } else {
    const clamped = clampLightboxPan(
      lightboxZoom.translateX,
      lightboxZoom.translateY,
      clampedScale
    );
    lightboxZoom.translateX = clamped.x;
    lightboxZoom.translateY = clamped.y;
  }
  applyLightboxTransform();
}

function zoomLightboxBy(delta) {
  if (!isImageLightboxOpen()) {
    return;
  }
  setLightboxScale(lightboxZoom.scale + delta);
}

function toggleLightboxDoubleClickZoom() {
  if (!isImageLightboxOpen()) {
    return;
  }
  if (lightboxZoom.scale <= LIGHTBOX_ZOOM_MIN + 0.01) {
    setLightboxScale(LIGHTBOX_ZOOM_DBLCLICK);
  } else {
    resetLightboxZoom();
  }
}

function handleLightboxPointerDown(event) {
  if (!isImageLightboxOpen() || lightboxZoom.scale <= LIGHTBOX_ZOOM_MIN) {
    return;
  }
  if (event.pointerType === 'mouse' && event.button !== 0) {
    return;
  }

  event.preventDefault();
  lightboxZoom.isPanning = true;
  lightboxZoom.pointerId = event.pointerId;
  lightboxZoom.startX = event.clientX;
  lightboxZoom.startY = event.clientY;
  lightboxZoom.originX = lightboxZoom.translateX;
  lightboxZoom.originY = lightboxZoom.translateY;

  try {
    elements.lightboxImage.setPointerCapture?.(event.pointerId);
  } catch {
    // Ignorar si pointer capture no está disponible
  }
  applyLightboxTransform();
}

function handleLightboxPointerMove(event) {
  if (!lightboxZoom.isPanning || event.pointerId !== lightboxZoom.pointerId) {
    return;
  }
  event.preventDefault();

  const nextX = lightboxZoom.originX + (event.clientX - lightboxZoom.startX);
  const nextY = lightboxZoom.originY + (event.clientY - lightboxZoom.startY);
  const clamped = clampLightboxPan(nextX, nextY, lightboxZoom.scale);

  lightboxZoom.translateX = clamped.x;
  lightboxZoom.translateY = clamped.y;
  applyLightboxTransform();
}

function handleLightboxPointerEnd(event) {
  if (!lightboxZoom.isPanning || event.pointerId !== lightboxZoom.pointerId) {
    return;
  }

  const moved =
    Math.abs(event.clientX - lightboxZoom.startX) > 3 ||
    Math.abs(event.clientY - lightboxZoom.startY) > 3;

  lightboxZoom.isPanning = false;
  lightboxZoom.pointerId = null;

  try {
    elements.lightboxImage.releasePointerCapture?.(event.pointerId);
  } catch {
    // Ignorar si ya fue liberado
  }

  if (moved) {
    lightboxZoom.suppressBackdropClick = true;
    setTimeout(() => {
      lightboxZoom.suppressBackdropClick = false;
    }, 0);
  }

  applyLightboxTransform();
}

function navigateLightbox(step) {
  if (!isImageLightboxOpen() || state.chatImages.length <= 1) {
    return;
  }
  const nextIndex = state.currentImageIndex + step;
  if (nextIndex < 0 || nextIndex >= state.chatImages.length) {
    return;
  }
  state.currentImageIndex = nextIndex;
  resetLightboxZoom();
  renderCurrentLightboxSlide();
}

function openImageLightbox(mediaUrl, caption = '', messageId = null) {
  if (!elements.imageLightbox || !isSafeImageDataUrl(mediaUrl)) {
    return;
  }

  const images = collectChatImages();
  let matchedIndex = -1;

  if (messageId) {
    matchedIndex = images.findIndex((item) => item.messageId === messageId);
  }
  if (matchedIndex < 0) {
    matchedIndex = images.findIndex((item) => item.mediaUrl === mediaUrl);
  }

  if (matchedIndex < 0) {
    state.chatImages = [
      {
        messageId,
        mediaUrl,
        caption: toSafeText(caption),
        isThumbnail: false,
      },
    ];
    state.currentImageIndex = 0;
  } else {
    state.chatImages = images;
    state.currentImageIndex = matchedIndex;
  }

  state.lightboxRetriedIds.clear();
  resetLightboxZoom();
  elements.imageLightbox.hidden = false;
  renderCurrentLightboxSlide();
}

function closeImageLightbox() {
  if (!elements.imageLightbox) {
    return;
  }
  resetLightboxZoom();
  elements.imageLightbox.hidden = true;
  elements.lightboxImage.removeAttribute('src');
  elements.lightboxCaption.textContent = '';
  elements.lightboxCaption.hidden = true;
  if (elements.lightboxCounter) {
    elements.lightboxCounter.textContent = '';
  }
  if (elements.btnLightboxPrev) {
    elements.btnLightboxPrev.hidden = true;
  }
  if (elements.btnLightboxNext) {
    elements.btnLightboxNext.hidden = true;
  }
  state.chatImages = [];
  state.currentImageIndex = -1;
  state.lightboxRetriedIds.clear();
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

function getAckDescriptor(status, customErrorText = null) {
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
      return {
        symbol: '⚠️ Error al enviar',
        className: 'ack-error',
        title: customErrorText || 'Error al enviar',
      };
    default:
      return { symbol: '✓', className: 'ack-sent', title: 'Enviado' };
  }
}

function getFilteredChats() {
  const query = state.searchQuery.trim().toLowerCase();
  if (!query) {
    return state.chats;
  }

  const source = Array.isArray(state.searchResults)
    ? state.searchResults
    : state.chats;

  return source.filter((chat) => {
    const name = (chat.name || '').toLowerCase();
    const preview = (chat.lastMessage || '').toLowerCase();
    const id = (chat.id || '').toLowerCase();
    return name.includes(query) || preview.includes(query) || id.includes(query);
  });
}

function renderChatList() {
  const filtered = getFilteredChats();
  elements.chatsCount.textContent = String(state.totalChats || state.chats.length);
  elements.chatList.textContent = '';

  if (filtered.length === 0) {
    elements.chatListEmpty.hidden = false;
    elements.chatListEmpty.textContent = state.searchQuery.trim()
      ? 'No se encontraron chats con esa búsqueda.'
      : 'No hay conversaciones disponibles todavía.';
    return;
  }

  elements.chatListEmpty.hidden = true;
  const seenIds = new Set();

  for (const chat of filtered) {
    if (!chat?.id || seenIds.has(chat.id)) {
      continue;
    }
    seenIds.add(chat.id);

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
      toSafeText(chat.lastMessage) || 'Sin mensajes recientes';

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

function clearSyncFallbackTimer() {
  if (state.syncFallbackTimer) {
    clearTimeout(state.syncFallbackTimer);
    state.syncFallbackTimer = null;
  }
}

function renderEmptyMessages(text, { showSyncButton = false } = {}) {
  elements.messagesContainer.textContent = '';
  state.activeMessages = [];
  state.renderedMessageIds.clear();

  const emptyEl = document.createElement('div');
  emptyEl.className = 'messages-empty';

  const msgSpan = document.createElement('div');
  msgSpan.textContent = toSafeText(text);
  emptyEl.appendChild(msgSpan);

  if (showSyncButton && state.selectedChatId) {
    const syncBtn = document.createElement('button');
    syncBtn.type = 'button';
    syncBtn.className = 'media-retry-btn';
    syncBtn.style.marginTop = '0.75rem';
    syncBtn.textContent = '🔄 Sincronizar mensajes';
    syncBtn.addEventListener('click', () => {
      if (!state.selectedChatId) {
        return;
      }
      renderEmptyMessages('Cargando mensajes...');
      socket.emit('chat:sync-history', { chatId: state.selectedChatId });
    });
    emptyEl.appendChild(syncBtn);
  }

  elements.messagesContainer.appendChild(emptyEl);
}

/**
 * Agrupa 2 o más imágenes consecutivas del mismo remitente dentro de una ventana de 30s
 * en un objeto virtual `type: 'album'` para renderizarlas en cuadrícula estilo WhatsApp Web.
 */
function groupConsecutiveImages(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return [];
  }

  const result = [];
  let imageRun = [];

  const flushImageRun = () => {
    if (imageRun.length === 0) {
      return;
    }
    if (imageRun.length === 1) {
      result.push(imageRun[0]);
    } else {
      const lastItem = imageRun[imageRun.length - 1];
      let firstCaption = '';
      for (const item of imageRun) {
        const candidate = getRealCaption(item.text);
        if (candidate) {
          firstCaption = candidate;
          break;
        }
      }

      result.push({
        type: 'album',
        id: lastItem.id,
        fromMe: Boolean(imageRun[0].fromMe),
        senderJid: imageRun[0].senderJid || '',
        senderName: imageRun[0].senderName || '',
        timestamp: lastItem.timestamp,
        status: lastItem.status,
        caption: firstCaption,
        items: imageRun.slice(),
      });
    }
    imageRun = [];
  };

  for (const msg of messages) {
    if (!msg) {
      continue;
    }

    if (msg.type === 'image') {
      if (imageRun.length === 0) {
        imageRun.push(msg);
      } else {
        const prev = imageRun[imageRun.length - 1];
        const sameSide = Boolean(msg.fromMe) === Boolean(prev.fromMe);
        const sameParticipant =
          !state.selectedChatId?.endsWith('@g.us') ||
          Boolean(msg.fromMe) ||
          (msg.senderJid || msg.senderName || '') ===
            (prev.senderJid || prev.senderName || '');
        const sameSender = sameSide && sameParticipant;
        const withinWindow =
          Math.abs((msg.timestamp || 0) - (prev.timestamp || 0)) <=
          ALBUM_GROUP_WINDOW_MS;

        if (sameSender && withinWindow) {
          imageRun.push(msg);
        } else {
          flushImageRun();
          imageRun.push(msg);
        }
      }
    } else {
      flushImageRun();
      result.push(msg);
    }
  }

  flushImageRun();
  return result;
}

function createMediaPlaceholderElement(msg, { compact = false } = {}) {
  const isAudio = msg?.type === 'audio';
  const isExpired = Boolean(msg?.mediaExpired);
  const placeholder = document.createElement('div');
  placeholder.className = 'media-placeholder';

  const statusText = document.createElement('span');
  statusText.className = 'media-placeholder-text';
  const isPending = Boolean(msg?.mediaPending) && !isExpired;
  if (isPending) {
    placeholder.classList.add('is-loading');
    statusText.textContent = compact
      ? 'Cargando…'
      : isAudio
        ? 'Cargando audio…'
        : 'Cargando imagen…';
  } else if (isExpired) {
    statusText.textContent = compact
      ? '⚠️ Expirado'
      : 'Archivo expirado en WhatsApp';
  } else if (isAudio) {
    statusText.textContent = 'Audio pendiente de descarga';
  } else {
    statusText.textContent = compact
      ? '⚠️ Imagen'
      : 'Imagen pendiente de descarga';
  }

  placeholder.appendChild(statusText);

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'media-retry-btn';
  retryBtn.hidden = isPending;
  retryBtn.textContent = isExpired
    ? '↻ Reintentar'
    : isAudio
      ? '🔄 Cargar audio'
      : compact
        ? '🔄 Cargar'
        : '🔄 Cargar imagen';
  retryBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!state.selectedChatId || !msg.id) {
      return;
    }
    placeholder.classList.add('is-loading');
    retryBtn.disabled = true;
    retryBtn.textContent = 'Cargando...';
    socket.emit('media:retry', {
      chatId: state.selectedChatId,
      messageId: msg.id,
    });
  });
  placeholder.appendChild(retryBtn);

  return placeholder;
}

function createAudioPlayerElement(msg) {
  const wrap = document.createElement('div');
  wrap.className = 'message-audio-wrap';

  const label = document.createElement('div');
  label.className = 'message-audio-label';

  const kindEl = document.createElement('span');
  kindEl.textContent = msg?.ptt ? '🎤 Nota de voz' : '🎵 Audio';
  label.appendChild(kindEl);

  if (Number(msg?.seconds) > 0) {
    const durEl = document.createElement('span');
    durEl.textContent = formatDuration(msg.seconds);
    label.appendChild(durEl);
  }

  const audioEl = document.createElement('audio');
  audioEl.className = 'message-audio';
  audioEl.controls = true;
  audioEl.preload = 'metadata';
  audioEl.src = msg.mediaUrl;

  wrap.append(label, audioEl);
  return wrap;
}

function createVideoPlayerElement(msg) {
  const videoEl = document.createElement('video');
  videoEl.className = 'message-video';
  videoEl.controls = true;
  videoEl.playsInline = true;
  videoEl.setAttribute('playsinline', '');
  videoEl.preload = 'metadata';
  if (msg?.gifPlayback) {
    videoEl.autoplay = true;
    videoEl.loop = true;
    videoEl.muted = true;
    videoEl.setAttribute('autoplay', '');
    videoEl.setAttribute('loop', '');
    videoEl.setAttribute('muted', '');
  }
  videoEl.src = msg.mediaUrl;
  return videoEl;
}

function formatVideoLoadButtonLabel(msg) {
  const durationLabel =
    Number(msg?.seconds) > 0 ? ` · ${formatDuration(msg.seconds)}` : '';
  return `▶ Cargar video${durationLabel}`;
}

function createVideoPlaceholderElement(msg) {
  const isExpired = Boolean(msg?.mediaExpired);
  const wrap = document.createElement('div');
  wrap.className = 'message-video-placeholder media-placeholder';

  if (isSafeImageDataUrl(msg?.thumbnailUrl)) {
    const thumbImg = document.createElement('img');
    thumbImg.className = 'message-video-thumb';
    thumbImg.src = msg.thumbnailUrl;
    thumbImg.alt = 'Vista previa de video';
    thumbImg.loading = 'lazy';
    wrap.appendChild(thumbImg);
  }

  const overlay = document.createElement('div');
  overlay.className = 'message-video-overlay';

  const statusText = document.createElement('span');
  statusText.className = 'media-placeholder-text video-placeholder-status';
  if (isExpired) {
    statusText.textContent = 'Archivo expirado en WhatsApp';
  } else {
    statusText.hidden = true;
  }

  const downloadBtn = document.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.className = 'media-retry-btn video-download-btn';
  downloadBtn.textContent = isExpired
    ? '↻ Reintentar'
    : formatVideoLoadButtonLabel(msg);
  downloadBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!state.selectedChatId || !msg?.id) {
      return;
    }
    wrap.classList.add('is-loading');
    downloadBtn.disabled = true;
    downloadBtn.textContent = 'Descargando...';
    socket.emit('media:retry', {
      chatId: state.selectedChatId,
      messageId: msg.id,
    });
  });

  if (isExpired) {
    overlay.append(statusText, downloadBtn);
  } else {
    overlay.append(downloadBtn, statusText);
  }

  if (Number(msg?.seconds) > 0) {
    const durationBadge = document.createElement('span');
    durationBadge.className = 'video-duration-badge';
    durationBadge.textContent = formatDuration(msg.seconds);
    wrap.appendChild(durationBadge);
  }

  wrap.appendChild(overlay);
  return wrap;
}

function formatJidFallback(rawJid) {
  const safe = toSafeText(rawJid).trim();
  if (!safe) {
    return '';
  }

  const localPart = safe.split('@')[0].split(':')[0];
  const digits = localPart.replace(/\D/g, '');

  if (safe.endsWith('@lid')) {
    return localPart ? `~ID ${localPart.slice(-6)}` : '';
  }

  if (/^521\d{10}$/.test(digits)) {
    const local = digits.slice(3);
    return `+52 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }

  if (/^52\d{10}$/.test(digits)) {
    const local = digits.slice(2);
    return `+52 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }

  if (/^\d{10,15}$/.test(digits)) {
    return `+${digits}`;
  }

  return localPart || safe;
}

function resolveMessageSenderDisplayName(msg) {
  const resolved = toSafeText(msg?.senderName).trim();
  if (resolved && resolved !== 'Participante') {
    return resolved;
  }

  const push = toSafeText(msg?.pushName).trim();
  if (push) {
    return push.startsWith('~') ? push : `~${push}`;
  }

  return formatJidFallback(msg?.senderJid || msg?.senderLid) || 'Participante';
}

function getSenderColor(senderKey) {
  const key = toSafeText(senderKey);
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return SENDER_PALETTE[hash % SENDER_PALETTE.length];
}

function createMessageSenderElement(msg) {
  const isGroup = Boolean(
    state.selectedChatId && state.selectedChatId.endsWith('@g.us')
  );
  if (!isGroup || msg?.fromMe) {
    return null;
  }

  const displayName = resolveMessageSenderDisplayName(msg);
  const senderEl = document.createElement('div');
  senderEl.className = 'message-sender';
  senderEl.textContent = displayName;
  senderEl.style.color = getSenderColor(
    msg?.senderJid || msg?.senderLid || displayName
  );
  return senderEl;
}

function renderAlbumBubble(album) {
  const row = document.createElement('div');
  row.className = `message-row ${album.fromMe ? 'from-me' : 'from-them'}`;
  if (album.id) {
    row.dataset.messageId = album.id;
  }

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble has-image has-media is-album';
  if (album.id) {
    bubble.dataset.messageId = album.id;
  }

  const senderHeader = createMessageSenderElement(album);
  if (senderHeader) {
    bubble.appendChild(senderHeader);
  }
  if (msg.quoted) {
    bubble.appendChild(createQuotedMessageElement(msg.quoted));
  }

  const items = Array.isArray(album.items) ? album.items : [];
  const visibleItems = items.slice(0, 4);
  const extraCount = Math.max(0, items.length - 4);
  const gridCountClass = `count-${Math.min(4, Math.max(2, visibleItems.length))}`;

  const grid = document.createElement('div');
  grid.className = `album-grid ${gridCountClass}`;

  visibleItems.forEach((item, index) => {
    const cell = document.createElement('div');
    cell.className = 'album-cell';
    if (item.id) {
      cell.dataset.messageId = item.id;
    }

    const itemCaption = getRealCaption(item.text);
    if (item.mediaPending) {
      cell.classList.add('media-pending');
    }

    if (isSafeImageDataUrl(item.mediaUrl)) {
      cell.appendChild(
        createBubbleImageElement(
          item.mediaUrl,
          itemCaption,
          Boolean(item.isThumbnail),
          item.id || null
        )
      );
    } else {
      cell.appendChild(createMediaPlaceholderElement(item, { compact: true }));
    }

    if (index === 3 && extraCount > 0) {
      const overlay = document.createElement('div');
      overlay.className = 'album-more-overlay';
      overlay.textContent = `+${extraCount}`;
      cell.appendChild(overlay);
    }

    grid.appendChild(cell);
  });

  bubble.appendChild(grid);

  if (album.caption) {
    const textEl = document.createElement('p');
    textEl.className = 'message-text';
    textEl.textContent = toSafeText(album.caption);
    bubble.appendChild(textEl);
  }

  const metaEl = document.createElement('div');
  metaEl.className = 'message-meta';

  const timeEl = document.createElement('span');
  timeEl.className = 'message-time';
  timeEl.textContent = formatTime(album.timestamp);
  metaEl.appendChild(timeEl);

  if (album.fromMe) {
    const ack = getAckDescriptor(album.status || 'sent');
    const ackEl = document.createElement('span');
    ackEl.className = `message-ack ${ack.className}`;
    ackEl.textContent = ack.symbol;
    ackEl.title = ack.title;
    metaEl.appendChild(ackEl);
  }

  bubble.appendChild(metaEl);

  const replyBtn = document.createElement('button');
  replyBtn.type = 'button';
  replyBtn.className = 'message-reply-btn';
  replyBtn.title = 'Responder';
  replyBtn.setAttribute('aria-label', 'Responder mensaje');
  replyBtn.textContent = '↩';
  replyBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    setReplyingTo(msg);
  });

  if (msg.fromMe) {
    row.append(replyBtn, bubble);
  } else {
    row.append(bubble, replyBtn);
  }
  return row;
}

function createBubbleImageElement(
  mediaUrl,
  captionText,
  isThumbnail = false,
  messageId = null
) {
  const imgEl = document.createElement('img');
  imgEl.className = 'message-image';
  if (messageId) {
    imgEl.dataset.messageId = messageId;
  }
  if (isThumbnail) {
    imgEl.classList.add('is-thumbnail');
  }
  imgEl.src = mediaUrl;
  imgEl.alt = captionText || 'Imagen de WhatsApp';
  imgEl.loading = 'lazy';
  imgEl.addEventListener('click', () => {
    // Lee siempre src y messageId actuales para abrir la versión HD y el índice exacto
    openImageLightbox(imgEl.src, captionText, imgEl.dataset.messageId || messageId);
  });
  return imgEl;
}

function jumpToQuotedMessage(quotedId) {
  if (!quotedId || !elements.messagesContainer) {
    return;
  }
  const target =
    findMessageRowByIds([quotedId]) ||
    elements.messagesContainer.querySelector(
      `[data-message-id="${CSS.escape(String(quotedId))}"]`
    );
  if (!target) {
    return;
  }

  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('message-highlight');
  void target.offsetWidth;
  target.classList.add('message-highlight');
  setTimeout(() => {
    target.classList.remove('message-highlight');
  }, 1500);
}

function createQuotedMessageElement(quoted) {
  const card = document.createElement('div');
  card.className = 'quoted-message';
  card.setAttribute('role', 'button');
  card.tabIndex = 0;

  const senderLabel = toSafeText(quoted?.senderName || '').trim() || 'Participante';
  const accentColor =
    senderLabel === 'Tú'
      ? '#00a884'
      : getSenderColor(quoted?.senderJid || senderLabel);

  card.style.borderLeftColor = accentColor;

  const senderEl = document.createElement('div');
  senderEl.className = 'quoted-sender';
  senderEl.style.color = accentColor;
  senderEl.textContent = senderLabel;

  const textEl = document.createElement('div');
  textEl.className = 'quoted-text';
  textEl.textContent = toSafeText(quoted?.text || '') || '💬 Mensaje';

  card.append(senderEl, textEl);

  const handleJump = (event) => {
    event.stopPropagation();
    if (quoted?.id) {
      jumpToQuotedMessage(quoted.id);
    }
  };
  card.addEventListener('click', handleJump);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleJump(event);
    }
  });

  return card;
}

function renderMessageBubble(msg) {
  if (msg?.type === 'album') {
    return renderAlbumBubble(msg);
  }

  const row = document.createElement('div');
  row.className = `message-row ${msg.fromMe ? 'from-me' : 'from-them'}`;
  if (msg.id) {
    row.dataset.messageId = msg.id;
  }

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  if (msg.id) {
    bubble.dataset.messageId = msg.id;
  }

  const senderHeader = createMessageSenderElement(msg);
  if (msg.mediaPending) {
    bubble.classList.add('media-pending');
  }
  if (senderHeader) {
    bubble.appendChild(senderHeader);
  }
  if (msg.quoted) {
    bubble.appendChild(createQuotedMessageElement(msg.quoted));
  }

  const safeText = toSafeText(msg.text);

  if (msg.type === 'image') {
    const realCaption = getRealCaption(safeText);

    if (isSafeImageDataUrl(msg.mediaUrl)) {
      bubble.classList.add('has-image', 'has-media');
      bubble.appendChild(
        createBubbleImageElement(
          msg.mediaUrl,
          realCaption,
          Boolean(msg.isThumbnail),
          msg.id || null
        )
      );
    } else {
      bubble.appendChild(createMediaPlaceholderElement(msg));
    }

    if (realCaption) {
      const textEl = document.createElement('p');
      textEl.className = 'message-text';
      textEl.textContent = realCaption;
      bubble.appendChild(textEl);
    }
  } else if (msg.type === 'audio') {
    bubble.classList.add('has-audio', 'has-media');
    if (isSafeAudioDataUrl(msg.mediaUrl)) {
      bubble.appendChild(createAudioPlayerElement(msg));
    } else {
      bubble.appendChild(createMediaPlaceholderElement(msg));
    }
  } else if (msg.type === 'video') {
    const realCaption = getRealCaption(safeText);
    bubble.classList.add('has-video', 'has-media');
    if (isSafeVideoDataUrl(msg.mediaUrl)) {
      bubble.appendChild(createVideoPlayerElement(msg));
    } else {
      bubble.appendChild(createVideoPlaceholderElement(msg));
    }

    if (realCaption) {
      const textEl = document.createElement('p');
      textEl.className = 'message-text';
      textEl.textContent = realCaption;
      bubble.appendChild(textEl);
    }
  } else {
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

  const replyBtn = document.createElement('button');
  replyBtn.type = 'button';
  replyBtn.className = 'message-reply-btn';
  replyBtn.title = 'Responder';
  replyBtn.setAttribute('aria-label', 'Responder mensaje');
  replyBtn.textContent = '↩';
  replyBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    setReplyingTo(msg);
  });

  if (msg.fromMe) {
    row.append(replyBtn, bubble);
  } else {
    row.append(bubble, replyBtn);
  }
  return row;
}

function updateRenderedMessageSender(msg) {
  if (!msg?.id || !state.selectedChatId?.endsWith('@g.us') || msg.fromMe) {
    return;
  }
  const displayName = resolveMessageSenderDisplayName(msg);
  const row = findMessageRowByIds([msg.id]);
  const senderEl = row?.querySelector('.message-sender');
  if (senderEl) {
    senderEl.textContent = displayName;
    senderEl.style.color = getSenderColor(
      msg.senderJid || msg.senderLid || displayName
    );
  }
}

function findMediaContainerByMessageId(messageId) {
  if (!messageId) {
    return null;
  }
  const targetId = String(messageId);
  const albumCells = elements.messagesContainer.querySelectorAll('.album-cell');
  for (const cell of albumCells) {
    if (cell.dataset.messageId === targetId) {
      return cell;
    }
  }
  return findMessageRowByIds([targetId]);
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
  for (const id of targets) {
    const fallback = elements.messagesContainer.querySelector(
      `.message-row[data-message-id="${CSS.escape(id)}"]`
    );
    if (fallback) {
      return fallback;
    }
  }
  return null;
}

const pendingSendSettlements = new Map();

function settlePendingSend(clientTempId) {
  if (!clientTempId) {
    return;
  }
  const entry = pendingSendSettlements.get(clientTempId);
  if (entry) {
    entry.settled = true;
    clearTimeout(entry.timeoutId);
    pendingSendSettlements.delete(clientTempId);
  }
}

const ACK_RANK = {
  error: 0,
  pending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

function resolveMonotonicAckStatus(currentStatus, nextStatus) {
  if (!nextStatus || !(nextStatus in ACK_RANK)) {
    return currentStatus || 'sent';
  }
  if (!currentStatus || !(currentStatus in ACK_RANK)) {
    return nextStatus;
  }
  return ACK_RANK[nextStatus] >= ACK_RANK[currentStatus]
    ? nextStatus
    : currentStatus;
}

function updateRenderedMessageAck(
  targetId,
  realMessageId,
  status,
  { errorMessage = null, mediaUrl = null, mimetype = null } = {}
) {
  let effectiveStatus = status;

  if (targetId && realMessageId && targetId !== realMessageId) {
    const tempRow = findMessageRowByIds([targetId]);
    const existingRealRow = findMessageRowByIds([realMessageId]);
    if (tempRow && existingRealRow && tempRow !== existingRealRow) {
      existingRealRow.remove();
    }

    const tempMsg = state.activeMessages.find((m) => m.id === targetId);
    if (tempMsg) {
      effectiveStatus = resolveMonotonicAckStatus(tempMsg.status, status);
      state.activeMessages = state.activeMessages.filter(
        (m) => m.id !== realMessageId || m === tempMsg
      );
      tempMsg.id = realMessageId;
      tempMsg.status = effectiveStatus;
      if (mediaUrl) {
        tempMsg.mediaUrl = mediaUrl;
      }
      if (mimetype) {
        tempMsg.mimetype = mimetype;
      }
    }
    state.renderedMessageIds.delete(targetId);
    state.renderedMessageIds.add(realMessageId);

    for (const slide of state.chatImages) {
      if (slide.messageId === targetId) {
        slide.messageId = realMessageId;
      }
    }
  } else {
    const targetMsg = state.activeMessages.find(
      (m) => m.id === (realMessageId || targetId)
    );
    if (targetMsg) {
      effectiveStatus = resolveMonotonicAckStatus(targetMsg.status, status);
      targetMsg.status = effectiveStatus;
      if (mediaUrl) {
        targetMsg.mediaUrl = mediaUrl;
      }
      if (mimetype) {
        targetMsg.mimetype = mimetype;
      }
    }
  }

  const row = findMessageRowByIds([targetId, realMessageId]);
  if (!row) {
    return;
  }

  if (realMessageId) {
    row.dataset.messageId = realMessageId;
    const bubbleEl = row.querySelector('.message-bubble');
    if (bubbleEl) {
      bubbleEl.dataset.messageId = realMessageId;
    }
    const imgEl = row.querySelector('.message-image');
    if (imgEl && (!imgEl.dataset.messageId || imgEl.dataset.messageId === targetId)) {
      imgEl.dataset.messageId = realMessageId;
    }
    state.renderedMessageIds.add(realMessageId);
  }

  if (mediaUrl && isSafeAudioDataUrl(mediaUrl)) {
    const audioEl = row.querySelector('audio.message-audio');
    if (audioEl && audioEl.getAttribute('src') !== mediaUrl) {
      audioEl.src = mediaUrl;
    }
  }

  const ackEl = row.querySelector('.message-ack');
  if (ackEl) {
    const ack = getAckDescriptor(effectiveStatus, errorMessage);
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

function renderMessages(messages = [], { showSyncButton = true } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    state.loadedMessagesCount = 0;
    renderEmptyMessages('No hay mensajes recientes en este chat.', {
      showSyncButton,
    });
    return;
  }

  elements.messagesContainer.textContent = '';
  state.renderedMessageIds.clear();

  const deduped = [];
  for (const msg of messages) {
    if (!msg) {
      continue;
    }
    if (msg.id) {
      if (state.renderedMessageIds.has(msg.id)) {
        continue;
      }
      state.renderedMessageIds.add(msg.id);
    }
    deduped.push(msg);
  }

  const ordered = sortMessagesChronologically(deduped);
  state.activeMessages = ordered;
  const grouped = groupConsecutiveImages(ordered);

  const fragment = document.createDocumentFragment();
  for (const entry of grouped) {
    fragment.appendChild(renderMessageBubble(entry));
  }

  elements.messagesContainer.appendChild(fragment);
  state.loadedMessagesCount = state.renderedMessageIds.size;
  syncLightboxGallery();
  scrollMessagesToBottom(false);
}

function prependOlderMessages(olderMessages = []) {
  if (!Array.isArray(olderMessages) || olderMessages.length === 0) {
    return;
  }

  const container = elements.messagesContainer;
  const oldScrollHeight = container.scrollHeight;
  const oldScrollTop = container.scrollTop;

  const dedupedOlder = [];
  for (const msg of olderMessages) {
    if (!msg) {
      continue;
    }
    if (msg.id) {
      if (state.renderedMessageIds.has(msg.id)) {
        continue;
      }
      state.renderedMessageIds.add(msg.id);
    }
    dedupedOlder.push(msg);
  }

  if (dedupedOlder.length === 0) {
    return;
  }

  const orderedOlder = sortMessagesChronologically(dedupedOlder);
  state.activeMessages = sortMessagesChronologically([
    ...orderedOlder,
    ...state.activeMessages,
  ]);
  const groupedOlder = groupConsecutiveImages(orderedOlder);

  const fragment = document.createDocumentFragment();
  for (const entry of groupedOlder) {
    fragment.appendChild(renderMessageBubble(entry));
  }

  const emptyEl = container.querySelector('.messages-empty');
  if (emptyEl) {
    emptyEl.remove();
  }

  container.prepend(fragment);
  state.loadedMessagesCount += orderedOlder.length;
  syncLightboxGallery();

  // Mantiene exactamente la misma posición visual sin saltos bruscos hacia arriba
  const newScrollHeight = container.scrollHeight;
  container.scrollTop = oldScrollTop + (newScrollHeight - oldScrollHeight);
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

  state.activeMessages = sortMessagesChronologically([
    ...state.activeMessages,
    msg,
  ]);
  elements.messagesContainer.appendChild(renderMessageBubble(msg));
  state.loadedMessagesCount += 1;
  syncLightboxGallery();
  scrollMessagesToBottom(true);
}

function clearActiveChat({ notifyServer = true } = {}) {
  clearSyncFallbackTimer();
  closeImageLightbox();
  const hadActiveChat = Boolean(state.selectedChatId);
  state.selectedChatId = null;
  state.loadedMessagesCount = 0;
  state.hasMoreMessages = false;
  state.isLoadingMoreMessages = false;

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
  clearSyncFallbackTimer();
  if (state.selectedChatId !== chat.id) {
    clearPendingImage();
    closeImageLightbox();
    finishVoiceRecording('cancel');
  }
  state.selectedChatId = chat.id;
  state.loadedMessagesCount = 0;
  state.hasMoreMessages = false;
  state.isLoadingMoreMessages = false;
  elements.activeChatName.textContent = chat.name || chat.id;
  elements.activeChatSubtitle.textContent = state.connected
    ? 'Conectado en tiempo real'
    : 'WhatsApp desconectado';
  setComposerEnabled(state.connected);
  renderChatList();
  renderEmptyMessages('Cargando mensajes...');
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

  if (isImageLightboxOpen()) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeImageLightbox();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      navigateLightbox(-1);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      navigateLightbox(1);
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomLightboxBy(LIGHTBOX_ZOOM_STEP);
      return;
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomLightboxBy(-LIGHTBOX_ZOOM_STEP);
      return;
    }
    if (event.key === '0') {
      event.preventDefault();
      resetLightboxZoom();
      return;
    }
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
    if (isVoiceRecordingActive()) {
      event.preventDefault();
      finishVoiceRecording('cancel');
      return;
    }

    if (state.replyingTo) {
      event.preventDefault();
      clearReplyingTo();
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

function requestMoreChats() {
  if (
    state.isLoadingMoreChats ||
    !state.hasMoreChats ||
    state.searchQuery.trim()
  ) {
    return;
  }
  state.isLoadingMoreChats = true;
  socket.emit('chats:load-more', {
    offset: state.chats.length,
    limit: CHATS_PAGE_SIZE,
  });
}

function handleChatListScroll(event) {
  const el = event.currentTarget;
  if (!el) {
    return;
  }
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 60) {
    requestMoreChats();
  }
}

function handleMessagesScroll() {
  if (
    !state.selectedChatId ||
    !state.hasMoreMessages ||
    state.isLoadingMoreMessages
  ) {
    return;
  }
  if (elements.messagesContainer.scrollTop <= 30) {
    state.isLoadingMoreMessages = true;
    socket.emit('chat:load-more-messages', {
      chatId: state.selectedChatId,
      offset: state.loadedMessagesCount,
    });
  }
}

elements.chatListWrapper?.addEventListener('scroll', handleChatListScroll, {
  passive: true,
});
elements.chatList?.addEventListener('scroll', handleChatListScroll, {
  passive: true,
});
elements.messagesContainer?.addEventListener('scroll', handleMessagesScroll, {
  passive: true,
});

elements.chatSearch.addEventListener('input', (event) => {
  state.searchQuery = event.target.value;
  const trimmed = state.searchQuery.trim();

  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }

  if (!trimmed) {
    state.searchResults = null;
    renderChatList();
    return;
  }

  // Muestra coincidencias locales inmediatas y consulta la lista completa en backend (debounce 250ms)
  renderChatList();
  state.searchTimer = setTimeout(() => {
    socket.emit('chats:search', { query: trimmed });
  }, 250);
});

function submitMessage() {
  const text = elements.messageInput.value.trim();
  if (!state.selectedChatId || !state.connected) {
    return;
  }

  const activeReply = state.replyingTo
    ? { ...state.replyingTo }
    : null;
  const quotedPayload = activeReply
    ? {
        id: activeReply.id,
        senderName: activeReply.senderName,
        type: activeReply.type,
        text: activeReply.text,
      }
    : null;

  if (state.pendingVideo) {
    const pending = state.pendingVideo;
    const clientTempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    appendMessage({
      id: clientTempId,
      fromMe: true,
      type: 'video',
      text,
      mediaUrl: pending.dataUrl,
      mimetype: pending.mimetype,
      gifPlayback: false,
      ...(quotedPayload ? { quoted: quotedPayload } : {}),
      timestamp: Date.now(),
      status: 'pending',
    });

    socket.emit('message:send-video', {
      chatId: state.selectedChatId,
      base64Data: pending.base64Data,
      mimetype: pending.mimetype,
      caption: text,
      quotedMessageId: activeReply?.id || null,
      clientTempId,
    });

    clearPendingImage();
    clearReplyingTo();
    elements.messageInput.value = '';
    autoResizeMessageInput();
    elements.messageInput.focus();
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
      ...(quotedPayload ? { quoted: quotedPayload } : {}),
      timestamp: Date.now(),
      status: 'pending',
    });

    socket.emit('message:send-image', {
      chatId: state.selectedChatId,
      base64Data: pending.base64Data,
      mimetype: pending.mimetype,
      caption: text,
      quotedMessageId: activeReply?.id || null,
      clientTempId,
    });

    clearPendingImage();
    clearReplyingTo();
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
    ...(quotedPayload ? { quoted: quotedPayload } : {}),
    timestamp: Date.now(),
    status: 'pending',
  });

  const targetChatId = state.selectedChatId;
  socket.emit(
    'message:send',
    {
      chatId: targetChatId,
      text,
      quotedMessageId: activeReply?.id || null,
      clientTempId,
    },
    (result) => {
      if (state.selectedChatId !== targetChatId) {
        return;
      }
      if (result?.ok) {
        updateRenderedMessageAck(
          clientTempId,
          result.message?.id || result.messageId || null,
          result.status || result.message?.status || result.message?.ack || 'sent'
        );
      } else {
        updateRenderedMessageAck(clientTempId, null, 'error', {
          errorMessage: result?.error || 'No se pudo enviar el mensaje.',
        });
      }
    }
  );

  clearReplyingTo();

  elements.messageInput.value = '';
  autoResizeMessageInput();
  elements.messageInput.focus();
}

const AUDIO_MIME_CANDIDATES = [
  'audio/ogg; codecs=opus',
  'audio/webm; codecs=opus',
  'audio/webm',
];

const voiceRecorder = {
  mediaRecorder: null,
  stream: null,
  chunks: [],
  mimeType: 'audio/ogg; codecs=opus',
  startedAt: 0,
  timerInterval: null,
  action: null,
  activeChatId: null,
  starting: false,
};

function isVoiceRecordingActive() {
  return Boolean(voiceRecorder.mediaRecorder || voiceRecorder.starting);
}

function pickSupportedAudioMimeType() {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return '';
  }
  for (const candidate of AUDIO_MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

function setRecordingUiActive(active) {
  if (elements.messageForm) {
    elements.messageForm.classList.toggle('is-recording', active);
  }
  if (elements.voiceRecordingBar) {
    elements.voiceRecordingBar.hidden = !active;
  }
  if (elements.btnSendRecording) {
    elements.btnSendRecording.disabled = !active;
  }
  if (!active && elements.recordingTimer) {
    elements.recordingTimer.textContent = '0:00';
  }
}

function cleanupVoiceRecorder() {
  if (voiceRecorder.timerInterval) {
    clearInterval(voiceRecorder.timerInterval);
    voiceRecorder.timerInterval = null;
  }
  if (voiceRecorder.stream) {
    try {
      voiceRecorder.stream.getTracks().forEach((track) => track.stop());
    } catch {
      // Ignorar errores al liberar pistas del micrófono
    }
  }
  voiceRecorder.mediaRecorder = null;
  voiceRecorder.stream = null;
  voiceRecorder.chunks = [];
  voiceRecorder.startedAt = 0;
  voiceRecorder.action = null;
  voiceRecorder.activeChatId = null;
  voiceRecorder.starting = false;
  setRecordingUiActive(false);
}

function emitRecordedAudioBlob(blob, mimeType, durationSeconds, targetChatId) {
  if (!blob || blob.size === 0 || !targetChatId || !state.connected) {
    return;
  }
  if (blob.size > MAX_CLIENT_AUDIO_BYTES) {
    elements.activeChatSubtitle.textContent =
      'La nota de voz supera el límite de 16 MB.';
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!isSafeAudioDataUrl(dataUrl)) {
      return;
    }

    const base64Index = dataUrl.indexOf(',');
    const base64Data = base64Index >= 0 ? dataUrl.slice(base64Index + 1) : '';
    if (!base64Data) {
      return;
    }

    const clientTempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const activeReply =
      state.selectedChatId === targetChatId && state.replyingTo
        ? { ...state.replyingTo }
        : null;

    if (state.selectedChatId === targetChatId) {
      appendMessage({
        id: clientTempId,
        fromMe: true,
        type: 'audio',
        text: '',
        mediaUrl: dataUrl,
        mimetype: mimeType,
        seconds: durationSeconds,
        ptt: true,
        ...(activeReply
          ? {
              quoted: {
                id: activeReply.id,
                senderName: activeReply.senderName,
                type: activeReply.type,
                text: activeReply.text,
              },
            }
          : {}),
        timestamp: Date.now(),
        status: 'pending',
      });
      if (activeReply) {
        clearReplyingTo();
      }
    }

    const entry = { settled: false, timeoutId: null };
    entry.timeoutId = setTimeout(() => {
      if (entry.settled) {
        return;
      }
      entry.settled = true;
      pendingSendSettlements.delete(clientTempId);
      const timeoutMsg =
        'Tiempo de espera agotado (20s) al enviar la nota de voz.';
      if (state.selectedChatId === targetChatId) {
        updateRenderedMessageAck(clientTempId, null, 'error', {
          errorMessage: timeoutMsg,
        });
        elements.activeChatSubtitle.textContent = `Error al enviar: ${timeoutMsg}`;
      }
    }, AUDIO_SEND_TIMEOUT_MS);
    pendingSendSettlements.set(clientTempId, entry);

    socket.emit(
      'message:send-audio',
      {
        chatId: targetChatId,
        base64Data,
        mimetype: mimeType,
        seconds: durationSeconds,
        quotedMessageId: activeReply?.id || null,
        clientTempId,
      },
      (result) => {
        if (entry.settled) {
          return;
        }
        settlePendingSend(clientTempId);

        if (result?.ok && result?.message) {
          if (state.selectedChatId === targetChatId) {
            updateRenderedMessageAck(
              clientTempId,
              result.message.id || result.messageId || null,
              result.status || result.message.status || 'sent',
              {
                mediaUrl: result.message.mediaUrl || null,
                mimetype: result.message.mimetype || null,
              }
            );
            elements.activeChatSubtitle.textContent = 'Conectado en tiempo real';
          }
          return;
        }

        const errorMsg =
          result?.error || 'No se pudo enviar la nota de voz.';
        if (state.selectedChatId === targetChatId) {
          updateRenderedMessageAck(clientTempId, null, 'error', {
            errorMessage: errorMsg,
          });
          elements.activeChatSubtitle.textContent = `Error al enviar: ${errorMsg}`;
        }
      }
    );
  };
  reader.readAsDataURL(blob);
}

async function startVoiceRecording() {
  if (!state.selectedChatId || !state.connected || isVoiceRecordingActive()) {
    return;
  }

  if (
    !navigator.mediaDevices?.getUserMedia ||
    typeof MediaRecorder === 'undefined'
  ) {
    elements.activeChatSubtitle.textContent =
      'Tu navegador no soporta grabación de notas de voz.';
    return;
  }

  const targetChatId = state.selectedChatId;
  voiceRecorder.starting = true;
  if (elements.btnRecordAudio) {
    elements.btnRecordAudio.disabled = true;
  }

  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    voiceRecorder.starting = false;
    if (elements.btnRecordAudio) {
      elements.btnRecordAudio.disabled = !(state.selectedChatId && state.connected);
    }
    const errName = error?.name || '';
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      elements.activeChatSubtitle.textContent =
        'Permiso de micrófono denegado.';
    } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      elements.activeChatSubtitle.textContent =
        'No se encontró ningún micrófono disponible.';
    } else {
      elements.activeChatSubtitle.textContent =
        'No se pudo iniciar la grabación de audio.';
    }
    return;
  }

  // Si el usuario cambió de chat o se desconectó mientras aceptaba el permiso
  if (!state.connected || state.selectedChatId !== targetChatId) {
    stream.getTracks().forEach((track) => track.stop());
    voiceRecorder.starting = false;
    if (elements.btnRecordAudio) {
      elements.btnRecordAudio.disabled = !(state.selectedChatId && state.connected);
    }
    return;
  }

  const selectedMime = pickSupportedAudioMimeType();
  let recorder;
  try {
    recorder = selectedMime
      ? new MediaRecorder(stream, { mimeType: selectedMime })
      : new MediaRecorder(stream);
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    voiceRecorder.starting = false;
    elements.activeChatSubtitle.textContent =
      'No se pudo inicializar el grabador de audio.';
    return;
  }

  voiceRecorder.starting = false;
  voiceRecorder.stream = stream;
  voiceRecorder.mediaRecorder = recorder;
  voiceRecorder.chunks = [];
  voiceRecorder.mimeType =
    recorder.mimeType || selectedMime || 'audio/ogg; codecs=opus';
  voiceRecorder.startedAt = Date.now();
  voiceRecorder.action = null;
  voiceRecorder.activeChatId = targetChatId;

  if (elements.btnRecordAudio) {
    elements.btnRecordAudio.disabled = false;
  }

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      voiceRecorder.chunks.push(event.data);
    }
  };

  recorder.onstop = () => {
    const action = voiceRecorder.action;
    const chatId = voiceRecorder.activeChatId;
    const chunks = voiceRecorder.chunks.slice();
    const mimeType =
      recorder.mimeType || voiceRecorder.mimeType || 'audio/ogg; codecs=opus';
    const elapsedSeconds = Math.max(
      1,
      Math.round((Date.now() - voiceRecorder.startedAt) / 1000)
    );

    cleanupVoiceRecorder();

    if (action !== 'send' || chunks.length === 0 || !chatId) {
      return;
    }

    const blob = new Blob(chunks, { type: mimeType });
    emitRecordedAudioBlob(blob, mimeType, elapsedSeconds, chatId);
  };

  setRecordingUiActive(true);
  if (elements.recordingTimer) {
    elements.recordingTimer.textContent = '0:00';
  }
  voiceRecorder.timerInterval = setInterval(() => {
    if (!elements.recordingTimer || !voiceRecorder.startedAt) {
      return;
    }
    const elapsed = Math.floor((Date.now() - voiceRecorder.startedAt) / 1000);
    elements.recordingTimer.textContent = formatDuration(elapsed);
  }, 500);

  recorder.start();
}

function finishVoiceRecording(action) {
  const recorder = voiceRecorder.mediaRecorder;
  if (!recorder) {
    if (voiceRecorder.stream || voiceRecorder.starting) {
      cleanupVoiceRecorder();
    }
    return;
  }

  voiceRecorder.action = action;
  if (elements.btnSendRecording) {
    elements.btnSendRecording.disabled = true;
  }

  if (recorder.state !== 'inactive') {
    try {
      recorder.stop();
      return;
    } catch {
      // Continuar con limpieza segura si stop() falla
    }
  }
  cleanupVoiceRecorder();
}

elements.btnRecordAudio?.addEventListener('click', () => {
  startVoiceRecording();
});

elements.btnCancelRecording?.addEventListener('click', () => {
  finishVoiceRecording('cancel');
  elements.messageInput.focus();
});

elements.btnSendRecording?.addEventListener('click', () => {
  finishVoiceRecording('send');
});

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

elements.btnCancelReply?.addEventListener('click', () => {
  clearReplyingTo();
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

// Evita que soltar un archivo en cualquier zona de la ventana reemplace la página
window.addEventListener('dragover', (event) => {
  event.preventDefault();
});

window.addEventListener('drop', (event) => {
  event.preventDefault();
  resetDropZone();
});

window.addEventListener('dragend', resetDropZone);

elements.chatMain?.addEventListener('dragenter', (event) => {
  if (!hasDraggedFiles(event.dataTransfer) || !canAcceptDroppedImage()) {
    return;
  }
  event.preventDefault();
  state.dragCounter += 1;
  setDropZoneVisible(true);
});

elements.chatMain?.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (hasDraggedFiles(event.dataTransfer) && canAcceptDroppedImage()) {
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    if (state.dragCounter <= 0) {
      state.dragCounter = 1;
      setDropZoneVisible(true);
    }
  } else if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'none';
  }
});

elements.chatMain?.addEventListener('dragleave', (event) => {
  if (!hasDraggedFiles(event.dataTransfer) && state.dragCounter === 0) {
    return;
  }
  state.dragCounter = Math.max(0, state.dragCounter - 1);
  if (state.dragCounter === 0) {
    setDropZoneVisible(false);
  }
});

elements.chatMain?.addEventListener('drop', (event) => {
  event.preventDefault();
  event.stopPropagation();
  resetDropZone();

  if (!canAcceptDroppedImage()) {
    return;
  }

  const files = Array.from(event.dataTransfer?.files || []);
  if (files.length === 0) {
    return;
  }

  const mediaFile = files.find(
    (file) =>
      file?.type &&
      (file.type.startsWith('image/') || file.type.startsWith('video/'))
  );
  stageImageFile(mediaFile || files[0]);
});

elements.btnCloseLightbox?.addEventListener('click', closeImageLightbox);
elements.btnLightboxPrev?.addEventListener('click', () => navigateLightbox(-1));
elements.btnLightboxNext?.addEventListener('click', () => navigateLightbox(1));
elements.btnLightboxZoomIn?.addEventListener('click', () =>
  zoomLightboxBy(LIGHTBOX_ZOOM_STEP)
);
elements.btnLightboxZoomOut?.addEventListener('click', () =>
  zoomLightboxBy(-LIGHTBOX_ZOOM_STEP)
);
elements.btnLightboxZoomReset?.addEventListener('click', resetLightboxZoom);

elements.lightboxStage?.addEventListener(
  'wheel',
  (event) => {
    if (!isImageLightboxOpen()) {
      return;
    }
    event.preventDefault();
    const step = event.deltaY < 0 ? LIGHTBOX_ZOOM_STEP : -LIGHTBOX_ZOOM_STEP;
    zoomLightboxBy(step);
  },
  { passive: false }
);

elements.lightboxImage?.addEventListener('dblclick', (event) => {
  event.preventDefault();
  toggleLightboxDoubleClickZoom();
});
elements.lightboxImage?.addEventListener('pointerdown', handleLightboxPointerDown);
elements.lightboxImage?.addEventListener('pointermove', handleLightboxPointerMove);
elements.lightboxImage?.addEventListener('pointerup', handleLightboxPointerEnd);
elements.lightboxImage?.addEventListener('pointercancel', handleLightboxPointerEnd);

elements.imageLightbox?.addEventListener('click', (event) => {
  if (lightboxZoom.suppressBackdropClick) {
    return;
  }
  if (
    event.target === elements.imageLightbox ||
    (event.target === elements.lightboxStage &&
      lightboxZoom.scale <= LIGHTBOX_ZOOM_MIN)
  ) {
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

const SOUND_PREF_KEY = 'whatsapp_sound_enabled';
let notificationAudioCtx = null;

function isNotificationSoundEnabled() {
  try {
    const raw = localStorage.getItem(SOUND_PREF_KEY);
    return raw === null ? true : raw !== 'false';
  } catch {
    return true;
  }
}

function setNotificationSoundEnabled(enabled) {
  try {
    localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignorar si localStorage no está disponible
  }
  updateSoundToggleButton(enabled);
}

function updateSoundToggleButton(enabled = isNotificationSoundEnabled()) {
  if (!elements.btnToggleSound) {
    return;
  }
  elements.btnToggleSound.textContent = enabled ? '🔔' : '🔕';
  elements.btnToggleSound.title = enabled
    ? 'Silenciar notificaciones de sonido'
    : 'Activar notificaciones de sonido';
  elements.btnToggleSound.setAttribute('aria-pressed', String(enabled));
}

function unlockNotificationAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    return null;
  }
  if (!notificationAudioCtx) {
    notificationAudioCtx = new AudioCtx();
  }
  if (notificationAudioCtx.state === 'suspended') {
    notificationAudioCtx.resume().catch(() => {});
  }
  return notificationAudioCtx;
}

function playIncomingNotificationSound() {
  if (!isNotificationSoundEnabled()) {
    return;
  }
  const ctx = unlockNotificationAudio();
  if (!ctx || ctx.state !== 'running') {
    return;
  }

  try {
    const now = ctx.currentTime;
    const playTone = (startTime, freq, duration, peakGain) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startTime);
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.01);
    };

    // Doble chime suave estilo mensajería
    playTone(now, 660, 0.11, 0.08);
    playTone(now + 0.095, 880, 0.14, 0.07);
  } catch {
    // Ignorar errores de audio del navegador
  }
}

updateSoundToggleButton();
window.addEventListener('pointerdown', unlockNotificationAudio, { once: true });
window.addEventListener('keydown', unlockNotificationAudio, { once: true });

elements.btnToggleSound?.addEventListener('click', () => {
  unlockNotificationAudio();
  const next = !isNotificationSoundEnabled();
  setNotificationSoundEnabled(next);
  if (next) {
    playIncomingNotificationSound();
  }
});

document.addEventListener('click', (event) => {
  const restartBtn = event.target?.closest?.('#btn-restart-connection');
  if (!restartBtn || restartBtn.disabled) {
    return;
  }

  console.log('[UI] Clic en Reiniciar conexión');
  restartBtn.disabled = true;
  restartBtn.classList.add('is-spinning');
  updateNetworkStatusPill('reconnecting', 'Reiniciando conexión...');
  if (state.selectedChatId) {
    elements.activeChatSubtitle.textContent = 'Reiniciando conexión...';
  }

  let finished = false;
  const resetBtn = () => {
    if (finished) {
      return;
    }
    finished = true;
    restartBtn.disabled = false;
    restartBtn.classList.remove('is-spinning');
  };

  const safetyTimer = setTimeout(resetBtn, 15000);

  socket.emit('server:restart', {}, (result) => {
    clearTimeout(safetyTimer);
    resetBtn();
    if (result?.ok) {
      if (state.selectedChatId) {
        socket.emit('chat:select', state.selectedChatId);
      }
    } else if (state.selectedChatId) {
      elements.activeChatSubtitle.textContent =
        result?.error || 'Error al reiniciar la conexión.';
    }
  });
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

function getSeenReleaseNotesKey(version) {
  return `wa_seen_release_notes_${String(version || '').trim()}`;
}

function hasSeenReleaseNotes(version) {
  if (!version) {
    return true;
  }
  try {
    return localStorage.getItem(getSeenReleaseNotesKey(version)) === '1';
  } catch {
    return true;
  }
}

function markReleaseNotesSeen(version) {
  if (!version) {
    return;
  }
  try {
    localStorage.setItem(getSeenReleaseNotesKey(version), '1');
  } catch {
    // Ignorar si localStorage no está disponible
  }
}

function renderBannerReleaseNotes(notes = [], { expanded = false } = {}) {
  if (!elements.updateBannerNotes) {
    return;
  }
  const cleanNotes = Array.isArray(notes)
    ? notes.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : [];
  elements.updateBannerNotes.textContent = '';
  for (const item of cleanNotes) {
    const li = document.createElement('li');
    li.textContent = toSafeText(item.trim());
    elements.updateBannerNotes.appendChild(li);
  }
  const shouldShow = cleanNotes.length > 0 && expanded;
  elements.updateBannerNotes.hidden = !shouldShow;
  if (elements.btnToggleReleaseNotes) {
    elements.btnToggleReleaseNotes.textContent = shouldShow
      ? 'Ocultar novedades'
      : 'Ver novedades';
  }
}

elements.btnToggleReleaseNotes?.addEventListener('click', () => {
  if (!elements.updateBannerNotes) {
    return;
  }
  const nextVisible = elements.updateBannerNotes.hidden;
  elements.updateBannerNotes.hidden = !nextVisible;
  elements.btnToggleReleaseNotes.textContent = nextVisible
    ? 'Ocultar novedades'
    : 'Ver novedades';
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
  if (elements.btnToggleReleaseNotes) {
    elements.btnToggleReleaseNotes.hidden = true;
  }
  socket.emit('update:apply');
});

elements.btnDismissUpdate?.addEventListener('click', () => {
  if (state.showingInstalledNotesVersion) {
    markReleaseNotesSeen(state.showingInstalledNotesVersion);
    state.showingInstalledNotesVersion = null;
  } else {
    state.updateDismissed = true;
  }
  if (elements.updateBanner) {
    elements.updateBanner.hidden = true;
  }
});

/* ===========================
   Eventos de Socket.io
   =========================== */
function normalizeChatsPayload(payload) {
  if (Array.isArray(payload)) {
    return {
      chats: payload,
      totalChats: payload.length,
      hasMore: false,
    };
  }
  const chats = Array.isArray(payload?.chats) ? payload.chats : [];
  const totalChats =
    typeof payload?.totalChats === 'number' ? payload.totalChats : chats.length;
  const hasMore = Boolean(payload?.hasMore);
  return { chats, totalChats, hasMore };
}

function handleChatsInit(payload) {
  const { chats, totalChats, hasMore } = normalizeChatsPayload(payload);
  state.chats = chats;
  state.totalChats = totalChats;
  state.hasMoreChats = hasMore;
  state.isLoadingMoreChats = false;

  if (totalChats === 0 && state.selectedChatId) {
    clearActiveChat({ notifyServer: false });
  }

  renderChatList();
}

function handleChatsUpdate(payload) {
  const { chats, totalChats, hasMore } = normalizeChatsPayload(payload);

  if (totalChats === 0) {
    state.chats = [];
    state.totalChats = 0;
    state.hasMoreChats = false;
    state.isLoadingMoreChats = false;
    if (state.selectedChatId) {
      clearActiveChat({ notifyServer: false });
    }
    renderChatList();
    return;
  }

  // Conserva chats ya paginados debajo y fusiona/reordena el bloque superior actualizado
  const mergedMap = new Map();
  for (const existing of state.chats) {
    if (existing?.id) {
      mergedMap.set(existing.id, existing);
    }
  }
  for (const incoming of chats) {
    if (incoming?.id) {
      mergedMap.set(incoming.id, incoming);
    }
  }

  state.chats = Array.from(mergedMap.values()).sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
  );
  state.totalChats = Math.max(totalChats, state.chats.length);
  state.hasMoreChats = hasMore && state.chats.length < state.totalChats;
  renderChatList();
}

function handleChatsMore(payload) {
  const { chats, totalChats, hasMore } = normalizeChatsPayload(payload);
  state.isLoadingMoreChats = false;

  // Si hay búsqueda activa, actualiza los resultados de búsqueda remota sin contaminar la paginación base
  if (state.searchQuery.trim()) {
    state.searchResults = chats;
    renderChatList();
    return;
  }

  const existingIds = new Set(state.chats.map((c) => c.id));
  for (const chat of chats) {
    if (chat?.id && !existingIds.has(chat.id)) {
      state.chats.push(chat);
      existingIds.add(chat.id);
    }
  }

  state.chats.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  state.totalChats = Math.max(totalChats, state.chats.length);
  state.hasMoreChats = hasMore && state.chats.length < state.totalChats;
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
    state.showingInstalledNotesVersion = null;
    const incomingNotes = Array.isArray(payload.releaseNotes)
      ? payload.releaseNotes
      : [];
    elements.updateBannerText.textContent = `Nueva versión v${toSafeText(
      payload.latestVersion
    )} disponible`;
    elements.btnApplyUpdate.hidden = false;
    elements.btnApplyUpdate.disabled = false;
    elements.btnApplyUpdate.textContent = 'Actualizar';
    if (elements.btnToggleReleaseNotes) {
      elements.btnToggleReleaseNotes.hidden = incomingNotes.length === 0;
    }
    renderBannerReleaseNotes(incomingNotes, { expanded: false });
    if (elements.btnDismissUpdate) {
      elements.btnDismissUpdate.hidden = false;
      elements.btnDismissUpdate.title = 'Más tarde';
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
    const installedNotes = Array.isArray(payload.currentReleaseNotes)
      ? payload.currentReleaseNotes
      : Array.isArray(payload.releaseNotes)
        ? payload.releaseNotes
        : [];
    const shouldShowWhatsNew =
      !state.reloadingAfterUpdate &&
      installedNotes.length > 0 &&
      payload.currentVersion &&
      !hasSeenReleaseNotes(payload.currentVersion);

    if (shouldShowWhatsNew && elements.updateBanner) {
      state.showingInstalledNotesVersion = payload.currentVersion;
      elements.updateBannerText.textContent = `🎉 Actualizado a v${toSafeText(
        payload.currentVersion
      )} — Novedades:`;
      elements.btnApplyUpdate.hidden = true;
      if (elements.btnToggleReleaseNotes) {
        elements.btnToggleReleaseNotes.hidden = true;
      }
      renderBannerReleaseNotes(installedNotes, { expanded: true });
      if (elements.btnDismissUpdate) {
        elements.btnDismissUpdate.hidden = false;
        elements.btnDismissUpdate.title = 'Entendido';
      }
      elements.updateBanner.hidden = false;
    } else if (elements.updateBanner && !state.reloadingAfterUpdate) {
      state.showingInstalledNotesVersion = null;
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
    state.showingInstalledNotesVersion = null;
    if (elements.updateBanner) {
      elements.updateBanner.hidden = false;
      elements.updateBannerText.textContent = toSafeText(
        payload.message,
        'Actualizando aplicación...'
      );
      elements.btnApplyUpdate.hidden = false;
      elements.btnApplyUpdate.disabled = true;
      elements.btnApplyUpdate.textContent = 'Actualizando...';
      if (elements.btnToggleReleaseNotes) {
        elements.btnToggleReleaseNotes.hidden = true;
      }
      if (elements.updateBannerNotes) {
        elements.updateBannerNotes.hidden = true;
      }
      if (elements.btnDismissUpdate) {
        elements.btnDismissUpdate.hidden = true;
      }
    }
    return;
  }

  if (stage === 'restarting') {
    state.reloadingAfterUpdate = true;
    state.showingInstalledNotesVersion = null;
    if (elements.updateBanner) {
      elements.updateBanner.hidden = false;
      elements.updateBannerText.textContent = toSafeText(
        payload.message,
        'Reiniciando para aplicar la nueva versión...'
      );
      elements.btnApplyUpdate.hidden = false;
      elements.btnApplyUpdate.disabled = true;
      elements.btnApplyUpdate.textContent = 'Reiniciando...';
      if (elements.btnToggleReleaseNotes) {
        elements.btnToggleReleaseNotes.hidden = true;
      }
      if (elements.updateBannerNotes) {
        elements.updateBannerNotes.hidden = true;
      }
    }
    return;
  }

  if (stage === 'error') {
    state.showingInstalledNotesVersion = null;
    if (elements.updateBanner) {
      elements.updateBanner.hidden = false;
      elements.updateBannerText.textContent = `Error al actualizar: ${toSafeText(
        payload.error,
        'intenta de nuevo'
      )}`;
      elements.btnApplyUpdate.hidden = false;
      elements.btnApplyUpdate.disabled = false;
      elements.btnApplyUpdate.textContent = 'Reintentar';
      if (elements.btnToggleReleaseNotes) {
        elements.btnToggleReleaseNotes.hidden = true;
      }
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

socket.on('chats:init', handleChatsInit);
socket.on('chats:update', handleChatsUpdate);
socket.on('chats:more', handleChatsMore);
socket.on('chats:search-results', (payload) => {
  const incomingQuery =
    typeof payload?.query === 'string' ? payload.query.trim() : '';
  if (incomingQuery !== state.searchQuery.trim()) {
    return;
  }
  state.searchResults = Array.isArray(payload?.chats) ? payload.chats : [];
  renderChatList();
});

socket.on('chat:history', ({ chatId, messages, hasMore, isLiveRefresh, syncing }) => {
  if (chatId !== state.selectedChatId) {
    return;
  }

  clearSyncFallbackTimer();
  const incoming = Array.isArray(messages) ? messages : [];
  state.hasMoreMessages = Boolean(hasMore);
  state.isLoadingMoreMessages = false;

  if (incoming.length === 0) {
    if (syncing) {
      renderEmptyMessages('Cargando mensajes...');
      state.syncFallbackTimer = setTimeout(() => {
        if (state.selectedChatId === chatId && state.loadedMessagesCount === 0) {
          renderEmptyMessages('No hay mensajes recientes en este chat.', {
            showSyncButton: true,
          });
        }
      }, 6000);
      return;
    }

    renderEmptyMessages('No hay mensajes recientes en este chat.', {
      showSyncButton: true,
    });
    return;
  }

  if (isLiveRefresh && state.loadedMessagesCount > 0) {
    const container = elements.messagesContainer;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    const isNearBottom = distanceFromBottom < 80;

    if (!isNearBottom) {
      for (const msg of incoming) {
        if (!msg?.id) {
          continue;
        }
        if (!state.renderedMessageIds.has(msg.id)) {
          appendMessage(msg);
        } else {
          updateRenderedMessageSender(msg);
        }
      }
      return;
    }
  }

  renderMessages(incoming);
});

socket.on('chat:sync-status', ({ chatId, requested, message }) => {
  if (chatId !== state.selectedChatId || state.loadedMessagesCount > 0) {
    return;
  }

  clearSyncFallbackTimer();

  if (requested) {
    renderEmptyMessages(message || 'Cargando mensajes...');
    state.syncFallbackTimer = setTimeout(() => {
      if (state.selectedChatId === chatId && state.loadedMessagesCount === 0) {
        renderEmptyMessages(
          'No llegaron mensajes adicionales desde WhatsApp.',
          { showSyncButton: true }
        );
      }
    }, 6000);
    return;
  }

  renderEmptyMessages(
    message || 'No hay mensajes recientes en este chat.',
    { showSyncButton: true }
  );
});

socket.on('chat:more-messages', ({ chatId, messages, hasMore }) => {
  if (chatId !== state.selectedChatId) {
    return;
  }
  state.isLoadingMoreMessages = false;
  state.hasMoreMessages = Boolean(hasMore);
  prependOlderMessages(messages);
});

socket.on(
  'message:media-updated',
  ({
    ok,
    chatId,
    messageId,
    type,
    mimetype,
    mediaUrl,
    isThumbnail,
    mediaExpired,
    canRetry,
  }) => {
    if (chatId !== state.selectedChatId || !messageId) {
      return;
    }

    const storedMsg = state.activeMessages.find((m) => m.id === messageId);
    const isVideoMedia =
      type === 'video' ||
      storedMsg?.type === 'video' ||
      isSafeVideoDataUrl(mediaUrl);
    const isAudioMedia =
      !isVideoMedia &&
      (type === 'audio' ||
        storedMsg?.type === 'audio' ||
        isSafeAudioDataUrl(mediaUrl));
    const validMediaUrl = isVideoMedia
      ? isSafeVideoDataUrl(mediaUrl)
      : isAudioMedia
        ? isSafeAudioDataUrl(mediaUrl)
        : isSafeImageDataUrl(mediaUrl);

    if (storedMsg) {
      storedMsg.mediaPending = false;
    }

    if (storedMsg && ok !== false && validMediaUrl) {
      storedMsg.mediaUrl = mediaUrl;
      if (mimetype) {
        storedMsg.mimetype = mimetype;
      }
      storedMsg.isThumbnail =
        isAudioMedia || isVideoMedia ? false : Boolean(isThumbnail);
      storedMsg.mediaExpired = false;
    }

    const targetNode = findMediaContainerByMessageId(messageId);
    const isAlbumCell = Boolean(targetNode?.classList?.contains('album-cell'));
    const host = isAlbumCell
      ? targetNode
      : targetNode?.querySelector('.message-bubble') || null;

    if (host) {
      // Cualquier resultado (éxito o fallo) detiene el indicador de carga
      host.classList.remove('media-pending');
      host.querySelector('.media-placeholder')?.classList.remove('is-loading');
    }

    if (ok !== false && validMediaUrl) {
      if (host) {
        const placeholder = host.querySelector('.media-placeholder');

        if (isVideoMedia) {
          host.classList.add('has-video', 'has-media');
          const videoNode = createVideoPlayerElement({
            ...(storedMsg || { id: messageId, gifPlayback: false }),
            mediaUrl,
            mimetype: mimetype || storedMsg?.mimetype,
          });
          const existingVideo = host.querySelector('video.message-video');
          if (existingVideo) {
            existingVideo.replaceWith(videoNode);
          } else if (placeholder) {
            placeholder.replaceWith(videoNode);
          } else {
            const senderHeader = host.querySelector('.message-sender');
            if (senderHeader) {
              senderHeader.after(videoNode);
            } else {
              host.prepend(videoNode);
            }
          }
          return;
        }

        if (isAudioMedia) {
          host.classList.add('has-audio', 'has-media');
          const audioNode = createAudioPlayerElement({
            ...(storedMsg || { id: messageId, ptt: true, seconds: 0 }),
            mediaUrl,
            mimetype: mimetype || storedMsg?.mimetype,
          });
          const existingAudioWrap = host.querySelector('.message-audio-wrap');
          if (existingAudioWrap) {
            existingAudioWrap.replaceWith(audioNode);
          } else if (placeholder) {
            placeholder.replaceWith(audioNode);
          } else {
            const senderHeader = host.querySelector('.message-sender');
            if (senderHeader) {
              senderHeader.after(audioNode);
            } else {
              host.prepend(audioNode);
            }
          }
          return;
        }

        const existingImg = host.querySelector('img.message-image');
        const captionText = storedMsg
          ? getRealCaption(storedMsg.text)
          : host.querySelector('.message-text')?.textContent || '';

        if (!isAlbumCell) {
          host.classList.add('has-image', 'has-media');
        }

        if (existingImg) {
          existingImg.src = mediaUrl;
          if (!isThumbnail) {
            existingImg.classList.remove('is-thumbnail');
          }
        } else {
          const freshImg = createBubbleImageElement(
            mediaUrl,
            captionText,
            Boolean(isThumbnail),
            messageId
          );
          if (placeholder) {
            placeholder.replaceWith(freshImg);
          } else {
            const senderHeader = host.querySelector('.message-sender');
            if (senderHeader) {
              senderHeader.after(freshImg);
            } else {
              host.prepend(freshImg);
            }
          }
        }
      }

      // Reconstruye el carrusel cronológico y actualiza la imagen activa si el lightbox está abierto
      syncLightboxGallery();
      return;
    }

    if (storedMsg && ok === false) {
      storedMsg.mediaExpired = Boolean(mediaExpired);
    }

    if (host) {
      const retryBtn = host.querySelector('.media-retry-btn');
      const statusEl = host.querySelector('.media-placeholder-text');
      const isDead = Boolean(mediaExpired) && canRetry === false;

      if (isDead || mediaExpired) {
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = isAlbumCell
            ? '⚠️ Expirado'
            : 'Archivo expirado en WhatsApp';
        }
        if (retryBtn) {
          retryBtn.hidden = false;
          retryBtn.disabled = false;
          retryBtn.textContent = '↻ Reintentar';
        }
        return;
      }

      if (retryBtn) {
        retryBtn.hidden = false;
        retryBtn.disabled = false;
        retryBtn.textContent = isVideoMedia
          ? formatVideoLoadButtonLabel(storedMsg)
          : isAudioMedia
            ? '🔄 Cargar audio'
            : isAlbumCell
              ? '🔄 Cargar'
              : '🔄 Cargar imagen';
      }
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = isAlbumCell
          ? '⚠️ Reintentar'
          : '⚠️ No se pudo descargar. Reintenta de nuevo';
      }
    }
  }
);

socket.on('message:new', ({ chatId, message, chat, clientTempId }) => {
  if (
    message &&
    !message.fromMe &&
    (document.hidden || chatId !== state.selectedChatId)
  ) {
    playIncomingNotificationSound();
  }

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
    if (clientTempId && state.renderedMessageIds.has(clientTempId)) {
      settlePendingSend(clientTempId);
      updateRenderedMessageAck(
        clientTempId,
        message.id || null,
        message.status || 'sent',
        {
          mediaUrl: message.mediaUrl || null,
          mimetype: message.mimetype || null,
        }
      );
      return;
    }
    if (message.id && state.renderedMessageIds.has(message.id)) {
      updateRenderedMessageAck(
        message.id,
        message.id,
        message.status || 'sent',
        {
          mediaUrl: message.mediaUrl || null,
          mimetype: message.mimetype || null,
        }
      );
      return;
    }
    appendMessage(message);
  }
});

socket.on('message:ack', (result) => {
  if (!result) {
    return;
  }

  if (result.clientTempId) {
    settlePendingSend(result.clientTempId);
  }

  if (result.chatId === state.selectedChatId) {
    updateRenderedMessageAck(
      result.clientTempId,
      result.messageId || result.message?.id,
      result.ok === false ? 'error' : result.status || 'sent',
      {
        errorMessage: result.ok === false ? result.error || null : null,
        mediaUrl: result.message?.mediaUrl || null,
        mimetype: result.message?.mimetype || null,
      }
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
