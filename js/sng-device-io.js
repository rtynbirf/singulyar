/* SINGULYAR device I/O bridge · progressive enhancement · local-first */
(function(root){
  'use strict';
  function ready(fn){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fn,{once:true});else fn();}
  function start(){
    var panel=document.getElementById('общение-доступно');
    if(!panel)return;
    var $=function(id){return document.getElementById(id);};
    var compose=$('sngCompose'), output=$('sngAccessibleOutput'), status=$('sngDeviceStatus');
    var selected='text', recognition=null, synth=root.speechSynthesis||null;
    var SpeechRecognition=root.SpeechRecognition||root.webkitSpeechRecognition||null;
    var caps={
      speechOut:!!(synth&&typeof root.SpeechSynthesisUtterance==='function'),
      speechIn:!!SpeechRecognition,
      vibration:!!(root.navigator&&typeof root.navigator.vibrate==='function'),
      semanticText:true,
      brailleViaScreenReader:true,
      physicalBrailleDriver:false,
      peerTransport:typeof root.RTCPeerConnection==='function'
    };
    root.SingulyarDeviceIO=Object.freeze({version:'1.1.0',capabilities:Object.freeze(caps)});
    var brailleModulePromise=null, brailleReport=null, brailleHardware=null;
    function loadBrailleModule(){if(!brailleModulePromise)brailleModulePromise=import('../БИБЛИОТЕКИ/adapter-os/adapters/braille.mjs');return brailleModulePromise;}
    $('sngBraillePrepare').addEventListener('click',async function(){
      var text=String(compose.value||'');if(!text){$('sngBrailleStatus').textContent='Введите текст перед преобразованием.';return;}
      try{var mod=await loadBrailleModule();
        if(!mod.списокТаблиц().some(function(t){return t.id==='rus-g1';})){
          if(!mod.registerBrailleTable({id:'rus-g1',таблица:mod.ТАБЛИЦА_RUS_G1,знакЗаглавной:[4,5]}))throw new Error('Не удалось зарегистрировать русскую таблицу Брайля.');
        }
        var result=mod.брайль({текст:text},'rus-g1');
        if(result.отказ){$('sngBrailleStatus').textContent='Преобразование отклонено: '+result.отказ;return;}
        brailleReport=result;$('sngBrailleCells').textContent=result.ячейки;
        $('sngBrailleStatus').textContent='output.braille: '+result.ячейки+' ячеек, таблица '+result.таблица+'. Это Unicode-представление, не подтверждение аппаратного вывода.';
      }catch(e){$('sngBrailleStatus').textContent='Адаптер Брайля недоступен: '+e.message;}
    });
    $('sngBrailleConnect').addEventListener('click',async function(){
      var profile=root.SNG_BRAILLE_DEVICE_PROFILE;
      if(!profile){$('sngBrailleStatus').textContent='Нет проверенного профиля производителя (VID/PID и кодировщик отчётов). Подключение не имитируется. Нужна модель дисплея и её протокол.';return;}
      try{var mod=await import('../БИБЛИОТЕКИ/adapter-os/adapters/braille-webhid.mjs');
        brailleHardware=mod.createBrailleWebHidAdapter({profile:profile,onStatus:function(s){$('sngBrailleStatus').textContent=s.state+': '+s.detail;}});
        var found=await brailleHardware.discover();if(!found.ok){$('sngBrailleStatus').textContent=found.reason;return;}
        var connected=await brailleHardware.requestFromUserGesture();$('sngBrailleStatus').textContent=connected.ok?'Подключено: '+connected.device.productName:connected.reason;
        $('sngBrailleSend').disabled=!connected.ok;
      }catch(e){$('sngBrailleStatus').textContent='WebHID недоступен: '+e.message;}
    });
    $('sngBrailleSend').addEventListener('click',async function(){
      if(!brailleHardware||!brailleReport){$('sngBrailleStatus').textContent='Сначала преобразуйте текст и подключите дисплей.';return;}
      var result=await brailleHardware.sendText(brailleReport.ячейки);
      $('sngBrailleStatus').textContent=result.ok?'HID-отчёт передан ('+result.bytes+' байт). Физическое обновление ячеек отдельно не подтверждено.':result.reason;
    });
    var peerIceServers=[{urls:'stun:stun.l.google.com:19302'}], peerTurnReady=false;
    $('sngLoadTurnConfig').addEventListener('click',async function(){
      var base=String($('sngLinkConfigUrl').value||'').trim().replace(/\/$/,'');
      if(!/^https:\/\//i.test(base)){$('sngTurnStatus').textContent='Укажите HTTPS-адрес действующего LINK.';return;}
      try{var response=await fetch(base+'/config',{cache:'no-store',credentials:'omit'});if(!response.ok)throw new Error('HTTP '+response.status);
        var config=await response.json();var servers=Array.isArray(config.iceServers)?config.iceServers:[];
        var turn=servers.filter(function(s){var urls=Array.isArray(s.urls)?s.urls:[s.urls];return urls.some(function(u){return typeof u==='string'&&/^turns?:/i.test(u);})&&typeof s.username==='string'&&typeof s.credential==='string';});
        if(!turn.length)throw new Error('LINK не вернул TURN credentials. Проверьте TURN_URL и TURN_SECRET на сервере.');
        peerIceServers=servers;peerTurnReady=true;
        $('sngTurnStatus').textContent='LINK выдал временные TURN credentials. Серверный TURN настроен; реальное relay ещё проверяется по ICE stats.';
      }catch(e){peerTurnReady=false;peerIceServers=[{urls:'stun:stun.l.google.com:19302'}];$('sngTurnStatus').textContent='TURN недоступен: '+e.message+'. Остаётся STUN; relay-only соединение не будет создано.';}
    });
    function announce(message){if(status)status.textContent=message;}
    function getCore(){return root.SingulyarCore;}
    function routePlan(modality,text){
      var core=getCore(), engineApi=root.SingulyarIntentEngine, registry=root.SingulyarAdapters;
      if(!core||!engineApi||!registry)return null;
      try{
        var intent=core.createIntent({intent:'message',text:text,fromModality:'text',toModality:modality,source:'sng-device-io',consentToSend:false});
        var transforms=['speech','tactile','aac'].map(function(to){return {from:'text',to:to,enabled:true,transform:function(value){return value;}};});
        var engine=engineApi.createIntentEngine({core:core,adapterRegistry:registry,transformations:transforms});
        var choices=[{id:'local-draft',adapterId:'local-draft',classes:['accessibility']},{id:'system-tts',adapterId:'system-tts',classes:['accessibility']}];
        var modalities={text:true,aac:true,tactile:caps.vibration,speech:caps.speechOut};
        var runtime={};
        if(caps.speechOut)runtime['system-tts']={status:'available',enabled:true,capabilityConfirmed:true};
        return engine.resolve({intent:intent,choices:choices,capabilities:{modalities:modalities,adapters:runtime},preferences:{allowTextFallback:true}});
      }catch(e){return null;}
    }
    function present(){
      var text=String(compose.value||'').trim();
      if(!text){announce('Сначала введите сообщение или выберите готовую фразу.');compose.focus();return;}
      var modality=selected==='braille'?'text':selected;
      var plan=routePlan(modality,text);
      output.textContent=text;
      if(selected==='braille'){
        announce('Текст доступен системному скринридеру. Подключённый к нему совместимый Брайль-дисплей может вывести этот текст. Прямой драйвер дисплея не подключён.');
      }else if(plan&&plan.status==='ready'){
        announce('Представление подготовлено локально: '+selected+'. Сообщение не отправлено.');
      }else if(plan&&plan.status==='draft'){
        announce('Локальное текстовое представление готово. Ничего не отправлено.');
      }else{
        announce('Текст показан локально. Автоматическая доставка не выполнялась.');
      }
      output.focus();
    }
    function speak(){
      var text=String(compose.value||'').trim();
      if(!text){announce('Нет текста для озвучивания.');return;}
      if(!caps.speechOut){announce('Голосовой вывод не поддерживается этим браузером. Используйте системный скринридер.');return;}
      try{
        synth.cancel();
        var utterance=new root.SpeechSynthesisUtterance(text);
        utterance.lang='ru-RU';utterance.rate=0.95;
        utterance.onstart=function(){announce('Идёт озвучивание голосом устройства.');};
        utterance.onend=function(){announce('Озвучивание завершено.');};
        utterance.onerror=function(){announce('Не удалось воспроизвести речь. Проверьте системные голоса.');};
        synth.speak(utterance);
      }catch(e){announce('Голосовой вывод недоступен: '+e.message);}
    }
    function stopSpeech(){
      if(synth)synth.cancel();
      if(recognition){try{recognition.stop();}catch(e){}}
      announce('Голосовой ввод и вывод остановлены.');
    }
    function startDictation(){
      if(!caps.speechIn){announce('Голосовой ввод не поддерживается этим браузером. Можно ввести текст вручную.');return;}
      if(recognition){try{recognition.stop();}catch(e){}recognition=null;}
      try{
        recognition=new SpeechRecognition();
        recognition.lang='ru-RU';recognition.continuous=false;recognition.interimResults=false;recognition.maxAlternatives=1;
        recognition.onstart=function(){announce('Слушаю. Разрешите доступ к микрофону, если браузер спросит.');};
        recognition.onresult=function(event){
          var result=event.results&&event.results[0]&&event.results[0][0];
          if(result&&result.transcript){compose.value=(compose.value?compose.value.trim()+' ':'')+result.transcript.trim();announce('Распознанный текст добавлен. Проверьте его перед использованием.');}
        };
        recognition.onerror=function(event){announce('Голосовой ввод: '+(event.error||'ошибка')+'. Можно продолжить набором текста.');};
        recognition.onend=function(){recognition=null;};
        recognition.start();
      }catch(e){recognition=null;announce('Не удалось запустить микрофон: '+e.message);}
    }
    function vibrate(){
      if(!caps.vibration){announce('Браузер или устройство не предоставляет API вибрации.');return;}
      try{
        var ok=root.navigator.vibrate([100,70,100]);
        announce(ok?'Тактильный сигнал передан системной функции вибрации.':'Устройство отклонило запрос вибрации.');
      }catch(e){announce('Вибрация недоступна: '+e.message);}
    }
    function chooseOutput(button){
      selected=button.getAttribute('data-output');
      panel.querySelectorAll('[data-output]').forEach(function(b){b.setAttribute('aria-pressed',String(b===button));});
      var labels={text:'Текст',speech:'Голос',aac:'Карточки AAC',braille:'Брайль-дисплей'};
      announce('Выбран способ представления: '+labels[selected]+'. Выбор можно изменить в любой момент.');
      if(selected==='braille')output.textContent='Вывод доступен через системный скринридер и совместимый с ним Брайль-дисплей. Введите сообщение и нажмите «Показать сообщение».';
      else if(selected==='aac')output.textContent='Выберите фразу AAC или введите собственное сообщение.';
      else output.textContent='Здесь появится выбранное сообщение.';
    }
    $('sngShowMessage').addEventListener('click',present);
    $('sngSpeechIn').addEventListener('click',startDictation);
    $('sngSpeak').addEventListener('click',speak);
    $('sngStop').addEventListener('click',stopSpeech);
    $('sngHaptic').addEventListener('click',vibrate);
    var aacStorageKey='singulyar.aac.phrases.v1', aacProfilesKey='singulyar.aac.profiles.v1', aacActiveProfile='default';
    function symbolStorageKey(){return profileStorageKey()+'.symbols.v1';}
    function readAacSymbols(){try{var v=JSON.parse(root.localStorage.getItem(symbolStorageKey())||'[]');return Array.isArray(v)?v.filter(function(x){return x&&typeof x.symbol==='string'&&typeof x.meaning==='string';}).slice(0,60):[];}catch(e){return [];}}
    function renderAacSymbols(){
      var host=$('sngAacPersonalSymbols');if(!host)return;host.textContent='';
      readAacSymbols().forEach(function(item,index){
        var button=document.createElement('button');button.type='button';button.textContent=item.symbol+' '+item.meaning;
        button.setAttribute('aria-label',item.meaning+' '+item.symbol);
        button.addEventListener('click',function(){aacSelectedPhrase=item.meaning;compose.value=(compose.value?compose.value+' ':'')+item.meaning;present();compose.focus();});
        host.appendChild(button);
      });
    }
    $('sngAacSymbolAdd').addEventListener('click',function(){
      var symbol=String($('sngAacSymbolValue').value||'').trim(),meaning=String($('sngAacSymbolMeaning').value||'').trim();
      if(!symbol||!meaning){announce('Укажите символ и его значение.');return;}
      var items=readAacSymbols();if(items.length>=60){announce('Достигнут предел: 60 личных символов.');return;}
      items.push({symbol:symbol,meaning:meaning});
      try{root.localStorage.setItem(symbolStorageKey(),JSON.stringify(items));$('sngAacSymbolValue').value='';$('sngAacSymbolMeaning').value='';renderAacSymbols();announce('Символ добавлен в персональный набор текущего профиля.');}
      catch(e){announce('Не удалось сохранить символ на этом устройстве.');}
    });
    $('sngAacSpeakSelected').addEventListener('click',function(){if(!aacSelectedPhrase){announce('Сначала выберите фразу или символ.');return;}compose.value=aacSelectedPhrase;speak();});

    try{var rememberedProfile=root.localStorage.getItem('singulyar.aac.active-profile.v1');if(rememberedProfile&&/^[a-z0-9_-]{1,40}$/i.test(rememberedProfile))aacActiveProfile=rememberedProfile;}catch(e){}
    var aacProfileSelect=$('sngAacProfile');
    function readProfiles(){try{var p=JSON.parse(root.localStorage.getItem(aacProfilesKey)||'["default"]');return Array.isArray(p)?p.filter(function(x){return typeof x==='string'&&/^[a-z0-9_-]{1,40}$/i.test(x);}).slice(0,20):['default'];}catch(e){return ['default'];}}
    function profileStorageKey(){return aacActiveProfile==='default'?aacStorageKey:aacStorageKey+'.'+aacActiveProfile;}
    function renderProfiles(){
      if(!aacProfileSelect)return;
      var profiles=readProfiles();aacProfileSelect.textContent='';
      profiles.forEach(function(name){var option=document.createElement('option');option.value=name;option.textContent=name==='default'?'Основной':name;aacProfileSelect.appendChild(option);});
      aacProfileSelect.value=aacActiveProfile;
    }
    if(aacProfileSelect)aacProfileSelect.addEventListener('change',function(){aacActiveProfile=aacProfileSelect.value;try{root.localStorage.setItem('singulyar.aac.active-profile.v1',aacActiveProfile);}catch(e){}renderCustomAac();loadAacSequence();});
    $('sngAacProfileCreate').addEventListener('click',function(){
      var label=String($('sngAacProfileName').value||'').trim();
      var translit={'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'};
      var id=label.toLowerCase().split('').map(function(ch){return translit[ch]!==undefined?translit[ch]:ch;}).join('').replace(/[^a-z0-9_-]+/g,'-').replace(/^-|-$/g,'').slice(0,40);
      if(!id){announce('Введите название профиля.');return;}
      var profiles=readProfiles();if(profiles.indexOf(id)!==-1){announce('Профиль с таким названием уже существует.');return;}
      if(profiles.length>=20){announce('Достигнут предел: 20 профилей.');return;}
      profiles.push(id);root.localStorage.setItem(aacProfilesKey,JSON.stringify(profiles));aacActiveProfile=id;root.localStorage.setItem('singulyar.aac.active-profile.v1',aacActiveProfile);renderProfiles();$('sngAacProfileName').value='';renderCustomAac();announce('Создан отдельный локальный профиль AAC.');
    });
    if(aacProfileSelect){if(readProfiles().indexOf(aacActiveProfile)<0)aacActiveProfile='default';renderProfiles();}

    var aacSequence=[], aacSelectedPhrase='', aacSequenceSelected=-1;
    var aacSequenceView=$('sngAacSequence');
    function aacSequenceKey(){return profileStorageKey()+'.sequence.v1';}
    function saveAacSequence(){
      try{root.localStorage.setItem(aacSequenceKey(),JSON.stringify(aacSequence));}
      catch(e){announce('Не удалось сохранить последовательность на этом устройстве.');}
    }
    function loadAacSequence(){
      try{var saved=JSON.parse(root.localStorage.getItem(aacSequenceKey())||'[]');
        aacSequence=Array.isArray(saved)?saved.filter(function(x){return typeof x==='string'&&x.trim().length>0&&x.length<=500;}).slice(0,12):[];
      }catch(e){aacSequence=[];}
      aacSequenceSelected=aacSequence.length?0:-1;renderAacSequence();
    }
    function renderAacSequence(){
      if(!aacSequenceView)return;
      aacSequenceView.textContent='';
      aacSequence.forEach(function(value,index){
        var item=document.createElement('li'),button=document.createElement('button');
        button.type='button';button.textContent=(index+1)+'. '+value;
        button.setAttribute('aria-pressed',String(index===aacSequenceSelected));
        button.addEventListener('click',function(){aacSequenceSelected=index;renderAacSequence();});
        item.appendChild(button);aacSequenceView.appendChild(item);
      });
    }
    function moveAacSequence(delta){
      var index=aacSequenceSelected,target=index+delta;
      if(index<0||target<0||target>=aacSequence.length)return;
      var item=aacSequence.splice(index,1)[0];aacSequence.splice(target,0,item);
      aacSequenceSelected=target;saveAacSequence();renderAacSequence();
    }
    function addAacSequencePhrase(value){
      value=String(value||'').trim();
      if(!value||aacSequence.length>=12)return;
      aacSelectedPhrase=value;aacSequence.push(value);aacSequenceSelected=aacSequence.length-1;saveAacSequence();renderAacSequence();
    }
    $('sngAacSequenceAdd').addEventListener('click',function(){addAacSequencePhrase(aacSelectedPhrase||compose.value);});
    $('sngAacSequenceUp').addEventListener('click',function(){moveAacSequence(-1);});
    $('sngAacSequenceDown').addEventListener('click',function(){moveAacSequence(1);});
    $('sngAacSequenceRemove').addEventListener('click',function(){if(aacSequenceSelected>=0){aacSequence.splice(aacSequenceSelected,1);aacSequenceSelected=Math.min(aacSequenceSelected,aacSequence.length-1);saveAacSequence();renderAacSequence();}});
    $('sngAacSequenceClear').addEventListener('click',function(){aacSequence=[];aacSequenceSelected=-1;saveAacSequence();renderAacSequence();});
    loadAacSequence();
    $('sngAacSequenceUse').addEventListener('click',function(){
      if(!aacSequence.length){announce('Сначала добавьте фразы в последовательность.');return;}
      compose.value=aacSequence.join(' ');present();announce('Последовательность подготовлена. Проверьте сообщение перед отправкой.');compose.focus();
    });

    var aacList=$('sngAacPhrases'), aacCategory=$('sngAacCategory'), aacNewText=$('sngAacNewText'), aacAdd=$('sngAacAdd');
    function readCustomAac(){
      try{var value=JSON.parse(root.localStorage.getItem(profileStorageKey())||'[]');return Array.isArray(value)?value.filter(function(x){return x&&typeof x.text==='string'&&typeof x.category==='string';}).slice(0,100):[];}catch(e){return [];}
    }
    function renderCustomAac(){
      if(!aacList)return;
      aacList.textContent='';
      var category=aacCategory?aacCategory.value:'all';
      readCustomAac().filter(function(x){return category==='all'||x.category===category;}).forEach(function(item,index){
        var button=document.createElement('button');button.type='button';button.textContent=item.text;button.setAttribute('data-custom-aac','');button.addEventListener('click',function(){aacSelectedPhrase=item.text;compose.value=item.text;present();announce('Ваша фраза выбрана. Можно добавить её в последовательность.');compose.focus();});aacList.appendChild(button);
      });
      if(!aacList.children.length){var empty=document.createElement('p');empty.className='device-note';empty.textContent='В этой категории пока нет личных фраз.';aacList.appendChild(empty);}
    }
    if(aacCategory)aacCategory.addEventListener('change',renderCustomAac);
    if(aacAdd)aacAdd.addEventListener('click',function(){
      var text=String(aacNewText&&aacNewText.value||'').trim();
      if(!text){announce('Введите фразу перед сохранением.');if(aacNewText)aacNewText.focus();return;}
      var items=readCustomAac();if(items.length>=100){announce('Достигнут предел: 100 личных фраз.');return;}
      items.push({text:text,category:aacCategory&&aacCategory.value!=='all'?aacCategory.value:'daily'});
      try{root.localStorage.setItem(profileStorageKey(),JSON.stringify(items));aacNewText.value='';renderCustomAac();announce('Личная фраза сохранена только на этом устройстве.');}
      catch(e){announce('Не удалось сохранить фразу локально. Проверьте настройки хранилища браузера.');}
    });
    renderCustomAac();renderAacSymbols();
    panel.querySelectorAll('[data-aac-symbol]').forEach(function(button){button.addEventListener('click',function(){var symbol=button.getAttribute('data-aac-symbol');compose.value=(compose.value?compose.value+' ':'')+symbol;present();aacSelectedPhrase=symbol;compose.focus();});});
    $('sngAacExport').addEventListener('click',function(){
      var payload={format:'singulyar-aac-profile',version:1,profile:aacActiveProfile,phrases:readCustomAac(),symbols:readAacSymbols()};
      var blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='singulyar-aac-'+aacActiveProfile+'.json';link.click();URL.revokeObjectURL(url);announce('Экспорт профиля подготовлен. Храните файл в безопасном месте.');
    });
    $('sngAacImport').addEventListener('change',function(){
      var file=this.files&&this.files[0];if(!file)return;
      var reader=new FileReader();reader.onload=function(){
        try{var data=JSON.parse(String(reader.result||''));if(!data||data.format!=='singulyar-aac-profile'||data.version!==1||!Array.isArray(data.phrases)||data.phrases.length>100||(data.symbols!==undefined&&!Array.isArray(data.symbols)))throw new Error('Неверный формат профиля.');
          var phrases=data.phrases.filter(function(p){return p&&typeof p.text==='string'&&p.text.trim()&&p.text.length<=500&&typeof p.category==='string';});
          root.localStorage.setItem(profileStorageKey(),JSON.stringify(phrases));if(Array.isArray(data.symbols)){var symbols=data.symbols.filter(function(x){return x&&typeof x.symbol==='string'&&x.symbol.length<=8&&typeof x.meaning==='string'&&x.meaning.trim()&&x.meaning.length<=80;}).slice(0,60);root.localStorage.setItem(symbolStorageKey(),JSON.stringify(symbols));}renderCustomAac();renderAacSymbols();announce('Профиль AAC импортирован в выбранный локальный профиль.');
        }catch(e){announce('Импорт отклонён: '+e.message);}
      };reader.readAsText(file);
    });
    panel.querySelectorAll('[data-aac]').forEach(function(button){
      button.addEventListener('click',function(){
        aacSelectedPhrase=button.getAttribute('data-aac')||'';
        compose.value=aacSelectedPhrase;
        present();
        announce('Фраза добавлена в сообщение. При необходимости отредактируйте её и выберите способ представления.');
        compose.focus();
      });
    });
    panel.querySelectorAll('[data-output]').forEach(function(button){button.addEventListener('click',function(){chooseOutput(button);});});
    document.addEventListener('visibilitychange',function(){if(document.hidden){if(synth)synth.cancel();if(recognition){try{recognition.stop();}catch(e){}}}});
    /* Прямой WebRTC DataChannel с ручным обменом SDP. Никакого relay/fallback.
       DTLS шифрует транспорт; сверка SDP fingerprint пользователями — единственная
       аутентификация в этом пилоте, поэтому её нельзя пропускать. */
    var peerPC=null, peerChannel=null, peerRestartAttempts=0, peerRestartTimer=null;
    var peerPending=new Map(), peerReceived=new Map(), PEER_ACK_TIMEOUT_MS=2000, PEER_MAX_RETRIES=3;
    function peerClearPending(id){var item=peerPending.get(id);if(item){clearTimeout(item.timer);peerPending.delete(id);}return item;}
    function peerRetry(id){var item=peerPending.get(id);if(!item)return;if(!peerChannel||peerChannel.readyState!=='open'){peerSay('Доставка '+id+' не подтверждена: канал недоступен.');return;}if(item.retries>=PEER_MAX_RETRIES){clearTimeout(item.timer);peerPending.delete(id);peerSay('Нет подтверждения доставки '+id+' после '+(PEER_MAX_RETRIES+1)+' попыток. Сообщение НЕ считается доставленным.');return;}item.retries++;try{peerChannel.send(item.serialized);item.timer=setTimeout(function(){peerRetry(id);},PEER_ACK_TIMEOUT_MS);peerSay('Повторная отправка '+id+' ('+item.retries+'/'+PEER_MAX_RETRIES+').');}catch(e){peerSay('Повторная отправка не удалась: '+e.message+'. Доставка не подтверждена.');}}
    var peerSdp=$('sngPeerSdp'), peerStatus=$('sngPeerStatus'), peerFingerprint=$('sngPeerFingerprint');
    var peerVerified=$('sngPeerVerified'), peerSend=$('sngPeerSend'), peerExpected=$('sngPeerExpectedFingerprint');
    if(peerFingerprint)peerFingerprint.style.whiteSpace='pre-wrap';
    function peerSay(message){if(peerStatus)peerStatus.textContent=message;}
    function peerFingerprints(){
      if(!peerPC||!peerPC.localDescription||!peerPC.remoteDescription)return;
      var local=(peerPC.localDescription.sdp.match(/a=fingerprint:sha-256 ([A-F0-9:]+)/i)||[])[1]||'не найден';
      var remote=(peerPC.remoteDescription.sdp.match(/a=fingerprint:sha-256 ([A-F0-9:]+)/i)||[])[1]||'не найден';
      peerFingerprint.textContent='ОТПЕЧАТОК ЭТОГО УСТРОЙСТВА: '+local+'\\nОТПЕЧАТОК СОБЕСЕДНИКА: '+remote+'\\nСравните отпечаток собеседника с его экраном по независимому каналу. На другом устройстве роли отпечатков будут обратными.';
    }
    function normalizeFingerprint(value){return String(value||'').replace(/[^a-f0-9]/gi,'').toUpperCase();}
    function remoteFingerprint(){
      if(!peerPC||!peerPC.remoteDescription)return '';
      return (peerPC.remoteDescription.sdp.match(/a=fingerprint:sha-256 ([A-F0-9:]+)/i)||[])[1]||'';
    }
    function peerRefreshSend(){
      var expected=normalizeFingerprint(peerExpected&&peerExpected.value);
      var actual=normalizeFingerprint(remoteFingerprint());
      var fingerprintMatches=!!(expected&&actual&&expected.length===64&&expected===actual);
      if(peerSend)peerSend.disabled=!(peerChannel&&peerChannel.readyState==='open'&&fingerprintMatches&&peerVerified&&peerVerified.checked);
      if(peerExpected)peerExpected.setAttribute('aria-invalid',String(!!expected&&!fingerprintMatches));
    }
    function peerBindChannel(channel){
      peerChannel=channel;channel.onopen=function(){peerSay('WebRTC DataChannel открыт. Передача зашифрована DTLS; проверьте отпечаток перед отправкой.');peerPending.forEach(function(item,id){if(item.timer)clearTimeout(item.timer);try{channel.send(item.serialized);item.timer=setTimeout(function(){peerRetry(id);},PEER_ACK_TIMEOUT_MS);}catch(e){peerSay('Ожидающее сообщение '+id+' не отправлено: '+e.message);}});peerRefreshSend();};
      channel.onclose=function(){peerSay('Прямой канал закрыт.');peerRefreshSend();};
      channel.onerror=function(){peerSay('Ошибка прямого канала.');peerRefreshSend();};
      channel.onmessage=function(event){
        try{var packet=JSON.parse(event.data);
          if(packet&&packet.type==='sng-text'&&typeof packet.messageId==='string'&&packet.messageId.length>0&&typeof packet.text==='string'){
            var duplicate=peerReceived.has(packet.messageId);if(!duplicate){output.textContent=packet.text;announce('Получено сообщение по прямому WebRTC-каналу.');output.focus();peerReceived.set(packet.messageId,Date.now());if(peerReceived.size>500)peerReceived.delete(peerReceived.keys().next().value);}
            channel.send(JSON.stringify({type:'sng-ack',messageId:packet.messageId,receivedAt:new Date().toISOString(),duplicate:duplicate}));
          }else if(packet&&packet.type==='sng-ack'&&typeof packet.messageId==='string'){
            var confirmed=peerClearPending(packet.messageId);peerSay(confirmed?'Получено подтверждение приёма сообщения '+packet.messageId+'. Доставка подтверждена.':'Получен ACK для '+packet.messageId+'.');
          }
        }catch(e){peerSay('Получен неизвестный формат сообщения; он не показан.');}
      };
      peerRefreshSend();
    }
    function newPeer(){
      if(typeof root.RTCPeerConnection!=='function')throw new Error('WebRTC не поддерживается этим браузером.');
      if(peerPC)peerPC.close();
      peerVerified.checked=false;if(peerExpected)peerExpected.value='';peerRefreshSend();
      var relayOnly=$('sngRelayOnly').checked;
      if(relayOnly&&!peerTurnReady)throw new Error('TURN credentials не загружены. Нельзя обещать relay-only без конфигурации LINK.');
      peerPC=new root.RTCPeerConnection({iceServers:peerIceServers,iceTransportPolicy:relayOnly?'relay':'all'});
      peerPC.onconnectionstatechange=function(){
        var state=peerPC.connectionState;
        if(state==='connected'){peerRestartAttempts=0;if(peerRestartTimer){clearTimeout(peerRestartTimer);peerRestartTimer=null;}peerSay('WebRTC: соединение установлено. Проверяем выбранную ICE-пару…');peerPC.getStats().then(function(stats){var pair=null;stats.forEach(function(s){if(s.type==='candidate-pair'&&s.state==='succeeded'&&(s.selected||s.nominated))pair=s;});if(!pair){peerSay('Соединение установлено, но выбранная ICE-пара не обнаружена в статистике.');return;}var local=stats.get(pair.localCandidateId),remote=stats.get(pair.remoteCandidateId);var relay=local&&local.candidateType==='relay'||remote&&remote.candidateType==='relay';peerSay('WebRTC connected. ICE: '+(relay?'RELAY подтверждён':'прямой/не relay')+'; local='+(local&&local.candidateType||'?')+', remote='+(remote&&remote.candidateType||'?')+'. Сверьте отпечаток перед отправкой.');}).catch(function(){peerSay('Соединение установлено; статистика ICE недоступна. Relay не подтверждён.');});}
        else if(state==='disconnected'||state==='failed'){peerSay('WebRTC: '+state+'. Пытаемся восстановить ICE-соединение…');if(!peerRestartTimer&&peerRestartAttempts<2)peerRestartTimer=setTimeout(restartPeerIce,2500);}
        else peerSay('WebRTC: '+state+'.');
      };
      peerPC.ondatachannel=function(event){peerBindChannel(event.channel);};
      return peerPC;
    }
    function waitIce(pc){
      return new Promise(function(resolve){
        if(pc.iceGatheringState==='complete'){resolve();return;}
        var timer=setTimeout(done,18000);
        function done(){clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',changed);resolve();}
        function changed(){if(pc.iceGatheringState==='complete')done();}
        pc.addEventListener('icegatheringstatechange',changed);
      });
    }
    function restartPeerIce(){
      peerRestartTimer=null;
      if(!peerPC||peerPC.connectionState==='closed'||peerRestartAttempts>=2)return;
      peerRestartAttempts++;
      try{
        if(typeof peerPC.restartIce==='function')peerPC.restartIce();
        peerPC.createOffer({iceRestart:true}).then(function(offer){return peerPC.setLocalDescription(offer);}).then(function(){return waitIce(peerPC);}).then(function(){
          if(!peerSdp)return;
          peerSdp.value=peerPC.localDescription.sdp;
          peerSay('Подготовлено ICE-предложение восстановления ('+peerRestartAttempts+'/2). Передайте обновлённый SDP собеседнику отдельным каналом и примените его ответ.');
        }).catch(function(e){peerSay('Автоматическое восстановление не удалось: '+e.message+'. Можно повторить вручную.');});
      }catch(e){peerSay('Восстановление соединения недоступно: '+e.message);}
    }
    function peerOffer(){
      try{
        var pc=newPeer();peerBindChannel(pc.createDataChannel('sng-message-v1',{ordered:true}));
        pc.createOffer().then(function(offer){return pc.setLocalDescription(offer);}).then(function(){return waitIce(pc);}).then(function(){
          peerSdp.value=pc.localDescription.sdp;peerSay('Предложение готово. Передайте весь SDP собеседнику отдельным каналом.');
        }).catch(function(e){peerSay('Не удалось создать предложение: '+e.message);});
      }catch(e){peerSay(e.message);}
    }
    function peerAnswer(){
      try{
        var pc=newPeer(), offer=String(peerSdp.value||'').trim();
        if(!offer)throw new Error('Сначала вставьте SDP-предложение собеседника.');
        return pc.setRemoteDescription({type:'offer',sdp:offer}).then(function(){
          peerFingerprints();return pc.createAnswer();
        }).then(function(answer){return pc.setLocalDescription(answer);}).then(function(){return waitIce(pc);}).then(function(){
          peerSdp.value=pc.localDescription.sdp;peerFingerprints();peerSay('Ответ готов. Передайте весь SDP-ответ инициатору.');
        }).catch(function(e){peerSay('Не удалось принять предложение: '+e.message);});
      }catch(e){peerSay(e.message);}
    }
    function peerApply(){
      try{
        var answer=String(peerSdp.value||'').trim();
        if(!peerPC||!answer)throw new Error('Создайте предложение и вставьте SDP-ответ собеседника.');
        peerPC.setRemoteDescription({type:'answer',sdp:answer}).then(function(){
          peerFingerprints();peerSay('Ответ принят. Ожидаем прямое соединение…');
        }).catch(function(e){peerSay('Не удалось применить ответ: '+e.message);});
      }catch(e){peerSay(e.message);}
    }
    if($('sngPeerOffer'))$('sngPeerOffer').addEventListener('click',peerOffer);
    if($('sngPeerAnswer'))$('sngPeerAnswer').addEventListener('click',peerAnswer);
    if($('sngPeerApply'))$('sngPeerApply').addEventListener('click',peerApply);
    if($('sngPeerRestart'))$('sngPeerRestart').addEventListener('click',function(){if(peerRestartTimer){clearTimeout(peerRestartTimer);peerRestartTimer=null;}peerRestartAttempts=0;restartPeerIce();});
    if(peerVerified)peerVerified.addEventListener('change',peerRefreshSend);
    if(peerExpected)peerExpected.addEventListener('input',peerRefreshSend);
    if($('sngPeerClose'))$('sngPeerClose').addEventListener('click',function(){
      if(peerRestartTimer){clearTimeout(peerRestartTimer);peerRestartTimer=null;}if(peerPC)peerPC.close();peerPC=null;peerChannel=null;peerRestartAttempts=0;peerVerified.checked=false;if(peerExpected)peerExpected.value='';peerRefreshSend();if(peerFingerprint)peerFingerprint.textContent='Соединение завершено.';peerSay('Не подключено.');
    });
    if($('sngPeerCopy'))$('sngPeerCopy').addEventListener('click',function(){
      if(!peerSdp.value){peerSay('Нет SDP для копирования.');return;}
      if(root.navigator.clipboard&&root.navigator.clipboard.writeText)root.navigator.clipboard.writeText(peerSdp.value).then(function(){peerSay('SDP скопирован. Передайте его собеседнику отдельным каналом.');}).catch(function(){peerSdp.select();peerSay('Автокопирование недоступно. Текст выделен — скопируйте вручную.');});
      else{peerSdp.select();peerSay('Текст выделен — скопируйте SDP вручную.');}
    });
    if(peerSend)peerSend.addEventListener('click',function(){
      var text=String(compose.value||'').trim();
      if(!text){peerSay('Введите сообщение перед отправкой.');return;}
      if(!peerVerified.checked||!peerChannel||peerChannel.readyState!=='open'||normalizeFingerprint(peerExpected&&peerExpected.value)!==normalizeFingerprint(remoteFingerprint())){peerSay('Передача заблокирована: нет открытого канала или введённый отпечаток собеседника не совпадает с DTLS-отпечатком.');peerRefreshSend();return;}
      try{var messageId=(root.crypto&&root.crypto.randomUUID)?root.crypto.randomUUID():String(Date.now())+'-'+Math.random().toString(16).slice(2);
        var serialized=JSON.stringify({type:'sng-text',messageId:messageId,text:text,sentAt:new Date().toISOString()});peerPending.set(messageId,{serialized:serialized,retries:0,timer:null});peerChannel.send(serialized);peerPending.get(messageId).timer=setTimeout(function(){peerRetry(messageId);},PEER_ACK_TIMEOUT_MS);
        peerSay('Сообщение '+messageId+' отправлено. Ожидается подтверждение получателя; при потере ACK будут повторы.');}
      catch(e){peerSay('Ошибка передачи: '+e.message);}
    });
    if(!caps.peerTransport&&$('sngPeerPanel'))$('sngPeerPanel').setAttribute('aria-description','WebRTC не поддерживается этим браузером.');
    var available=[];
    if(caps.speechIn)available.push('голосовой ввод');
    if(caps.speechOut)available.push('голосовой вывод');
    if(caps.vibration)available.push('вибрация');
    announce('Доступно на этом устройстве: '+(available.join(', ')||'ручной текст')+'. Брайль — через системный скринридер; прямой драйвер не подключён. Прямая связь двух устройств доступна в панели WebRTC ниже, если браузер поддерживает её.');
  }
  ready(start);
})(typeof window!=='undefined'?window:globalThis);
