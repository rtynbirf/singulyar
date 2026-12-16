/* SNG-INTENT-ENGINE/1 · bridge for the existing ·55 intent buttons.
 * Reuses the page's current visible tiles and their existing local door links.
 * Navigation only: no message send, no transport claim, no storage, no telemetry.
 * Device/accessibility capabilities are not inferred here; destination doors own those checks.
 */
(function () {
  'use strict';
  if (window.__SNG_INTENT_ENGINE_55__) return;
  var Core = window.SingulyarCore;
  var EngineApi = window.SingulyarIntentEngine;
  if (!Core || !EngineApi || !Core.createIntent || !Core.rankChoices) return;
  window.__SNG_INTENT_ENGINE_55__ = 'SNG-INTENT-ENGINE/1';

  var activeAdapters = [];
  var adapterRegistry = {
    list: function () { return activeAdapters.slice(); },
    get: function (id) { return activeAdapters.find(function (item) { return item.id === id; }) || null; }
  };
  var engine = EngineApi.createIntentEngine({ core: Core, adapterRegistry: adapterRegistry });
  var intentMap = {
    'сообщить': 'message',
    'спросить': 'talk',
    'показать': 'share',
    'позвать': 'gather',
    'договориться': 'talk',
    'оплатить': 'value',
    'подтвердить': 'message'
  };
  var categoryClasses = {
    direct: ['in-person'],
    digital: ['messaging', 'email', 'telephony', 'video-call', 'media-file'],
    value: ['value-transfer'],
    access: ['accessibility'],
    public: ['broadcast', 'social-network']
  };
  var categoryIntents = {
    direct: ['message', 'talk', 'access'],
    digital: ['message', 'talk', 'share', 'gather', 'publish', 'find'],
    value: ['value'],
    access: ['access', 'message', 'talk'],
    public: ['publish', 'share']
  };

  function localHref(anchor) {
    var href = anchor.getAttribute('href') || '';
    return href && !/^(?:[a-z]+:|\/\/|#)/i.test(href) ? href : '';
  }
  function collectVisibleDoorChoices() {
    var tiles = Array.prototype.slice.call(document.querySelectorAll('#grid .tile:not([hidden])'));
    var found = [];
    var seen = Object.create(null);
    tiles.forEach(function (tile) {
      var category = (tile.getAttribute('data-cat') || '').split(/\s+/)[0] || '';
      var classes = categoryClasses[category] || [];
      var supportedIntents = categoryIntents[category] || [];
      Array.prototype.forEach.call(tile.querySelectorAll('a.route'), function (anchor) {
        var href = localHref(anchor);
        if (!href || seen[href]) return;
        var label = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
        if (!label) return;
        var numberMatch = label.match(/·\s*(\d+)/);
        var id = numberMatch ? 'door-' + numberMatch[1] : 'door-' + found.length;
        var adapter = {
          id: id,
          label: label,
          kind: 'door-navigation',
          status: 'available',
          enabled: true,
          transport: false,
          supportedIntents: supportedIntents.slice(),
          supportedFrom: ['text'],
          supportedTo: ['text'],
          privacy: 'local-only',
          href: href
        };
        seen[href] = true;
        activeAdapters.push(adapter);
        found.push({
          id: id,
          adapterId: id,
          label: label,
          href: href,
          classes: classes.slice(),
          supportedIntents: supportedIntents.slice(),
          description: tile.querySelector('.hint') ? tile.querySelector('.hint').textContent.trim() : ''
        });
      });
    });
    return found;
  }
  function ensurePanel() {
    var panel = document.getElementById('sng-intent-engine-routes');
    if (panel) return panel;
    var host = document.querySelector('.intent');
    if (!host) return null;
    panel = document.createElement('div');
    panel.id = 'sng-intent-engine-routes';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-live', 'polite');
    panel.setAttribute('aria-atomic', 'false');
    panel.setAttribute('aria-label', 'Предложенные способы выполнить задачу');
    panel.style.cssText = 'display:grid;gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid #34504f';
    var heading = document.createElement('strong');
    heading.textContent = 'ПОДХОДЯЩИЕ СПОСОБЫ';
    heading.style.cssText = 'font-size:14px;line-height:1.35;color:var(--cyan,#7de2d1)';
    panel.appendChild(heading);
    host.appendChild(panel);
    return panel;
  }
  function showRoutes(rawIntent) {
    var panel = ensurePanel();
    if (!panel) return;
    while (panel.childNodes.length > 1) panel.removeChild(panel.lastChild);
    activeAdapters = [];
    var canonicalIntent = intentMap[rawIntent] || 'message';
    var baseIntent = Core.createIntent({
      intent: canonicalIntent,
      text: rawIntent,
      fromModality: 'text',
      toModality: 'text',
      urgency: 'normal',
      consentToSend: false
    });
    var choices = collectVisibleDoorChoices().filter(function (choice) {
      return choice.supportedIntents.indexOf(canonicalIntent) !== -1;
    });
    var ranked = Core.rankChoices(baseIntent, choices, {
      fromModality: 'text',
      toModality: 'text',
      urgency: 'normal'
    });
    var summary = document.createElement('p');
    summary.style.cssText = 'font-size:13px;line-height:1.45;color:var(--muted);margin:0';
    summary.textContent = choices.length
      ? 'Выберите раздел. Варианты упорядочены по соответствию действию. Откроется выбранный инструмент — сообщение не отправляется.'
      : 'Пока не найден подходящий раздел. Каталог остаётся доступен: измените запрос или фильтр и попробуйте ещё раз.';
    panel.appendChild(summary);
    ranked.forEach(function (choice, index) {
      var plan = engine.resolve({
        intent: baseIntent,
        choices: [choice],
        capabilities: { modalities: { text: true }, adapters: {} },
        preferences: { preferredModalities: ['text'], allowTextFallback: false },
        context: { fromModality: 'text', toModality: 'text', urgency: 'normal' }
      });
      var adapter = adapterRegistry.get(plan.adapterId);
      if (plan.status !== 'ready' || !adapter || adapter.kind !== 'door-navigation') return;
      var link = document.createElement('a');
      link.className = 'route';
      link.href = adapter.href;
      link.textContent = (index + 1) + '. ' + choice.label;
      link.title = 'Открыть выбранный раздел. Сообщение не отправляется.';
      link.style.cssText = 'display:flex;align-items:center;min-height:44px;padding:8px 12px;margin:0;text-align:left;font-size:14px;line-height:1.35;text-decoration:none';
      panel.appendChild(link);
      var detail = document.createElement('span');
      detail.style.cssText = 'display:block;font-size:12px;line-height:1.4;color:var(--muted);padding:0 3px 4px';
      detail.textContent = choice.description || 'Откроется выбранный раздел. Сообщение не отправляется.';
      panel.appendChild(detail);
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-intent]'), function (button) {
    button.addEventListener('click', function () {
      try { showRoutes(button.getAttribute('data-intent') || ''); }
      catch (error) {
        var panel = ensurePanel();
        if (!panel) return;
        var note = document.createElement('p');
        note.textContent = 'Не удалось показать варианты. Исходный каталог по-прежнему работает.';
        panel.appendChild(note);
      }
    });
  });
  window.SingulyarIntentHubBridge = Object.freeze({
    version: EngineApi.VERSION,
    refresh: function (label) { showRoutes(label || 'сообщить'); }
  });
})();