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
      peerTransport:false
    };
    root.SingulyarDeviceIO=Object.freeze({version:'1.0.0',capabilities:Object.freeze(caps)});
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
    panel.querySelectorAll('[data-aac]').forEach(function(button){
      button.addEventListener('click',function(){
        compose.value=button.getAttribute('data-aac')||'';
        present();
        announce('Фраза добавлена в сообщение. При необходимости отредактируйте её и выберите способ представления.');
        compose.focus();
      });
    });
    panel.querySelectorAll('[data-output]').forEach(function(button){button.addEventListener('click',function(){chooseOutput(button);});});
    document.addEventListener('visibilitychange',function(){if(document.hidden){if(synth)synth.cancel();if(recognition){try{recognition.stop();}catch(e){}}}});
    var available=[];
    if(caps.speechIn)available.push('голосовой ввод');
    if(caps.speechOut)available.push('голосовой вывод');
    if(caps.vibration)available.push('вибрация');
    announce('Доступно на этом устройстве: '+(available.join(', ')||'ручной текст')+'. Брайль — через системный скринридер; прямой драйвер не подключён. Связь между устройствами открывается отдельно в модуле ·22.');
  }
  ready(start);
})(typeof window!=='undefined'?window:globalThis);
