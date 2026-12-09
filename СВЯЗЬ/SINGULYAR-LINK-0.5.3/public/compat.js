/* СИНГУЛЯР LINK · capability negotiation v1
   Detects features locally. It never fingerprints the device or sends diagnostics. */
(() => {
  const summary = document.getElementById('capabilitySummary');
  const list = document.getElementById('capabilityList');
  if (!summary || !list) return;
  const has = value => Boolean(value);
  let storage = false;
  try { const k = '__sg_probe'; localStorage.setItem(k, '1'); localStorage.removeItem(k); storage = true; } catch {}
  const checks = [
    ['Прямой канал между устройствами', has(window.RTCPeerConnection) && has(window.RTCDataChannel), 'WebRTC DataChannel'],
    ['Транспортное шифрование канала', has(window.RTCPeerConnection), 'DTLS для WebRTC'],
    ['Камера и микрофон', has(navigator.mediaDevices?.getUserMedia), 'только после разрешения человека'],
    ['Локальное сохранение настроек', storage, storage ? 'доступно' : 'ограничено браузером'],
    ['Установка как приложение', has(navigator.serviceWorker) && window.isSecureContext, 'PWA / Service Worker'],
    ['Передача приглашения системным меню', has(navigator.share), 'Web Share API'],
    ['Копирование приглашения', has(navigator.clipboard?.writeText), 'Clipboard API'],
    ['Озвучивание текста', has(window.speechSynthesis), 'Speech Synthesis'],
    ['Тактильный сигнал', has(navigator.vibrate), 'Vibration API']
  ];
  const ready = checks.filter(x => x[1]).length;
  summary.textContent = 'Доступно ' + ready + ' из ' + checks.length + ' возможностей. Проверка выполняется на устройстве; модель, ОС и личные данные не отправляются.';
  for (const [label, ok, detail] of checks) {
    const li = document.createElement('li');
    li.textContent = (ok ? 'ДОСТУПНО' : 'НЕДОСТУПНО') + ' · ' + label + ' — ' + detail;
    li.dataset.available = String(ok); list.append(li);
  }
  if (!window.RTCPeerConnection || !window.RTCDataChannel) {
    const li = document.createElement('li');
    li.textContent = 'Резерв: откройте приглашение через доступный мессенджер, SMS или почту. Этот браузер не предоставляет прямой WebRTC-канал.';
    list.append(li);
  }
})();
