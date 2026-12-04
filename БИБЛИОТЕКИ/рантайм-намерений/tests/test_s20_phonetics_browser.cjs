'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function main(){
  const site=spawn('python3',['-m','http.server','8836','--bind','127.0.0.1','--directory',process.cwd()],{stdio:'ignore'});
  let browser;
  try{
    let ready=false;
    for(let i=0;i<60;i++){
      try{const r=await fetch('http://127.0.0.1:8836/СИНГУЛЯР_20_ФОНЕТИКА.html');if(r.ok){ready=true;break;}}catch(_){}
      await pause(200);
    }
    assert.ok(ready,'S20 static page did not start');
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({serviceWorkers:'block'});
    const page=await context.newPage();
    const remoteRequests=[];
    page.on('request',request=>{
      if(!request.url().startsWith('http://127.0.0.1:8836/')) remoteRequests.push(request.url());
    });
    await page.goto('http://127.0.0.1:8836/СИНГУЛЯР_20_ФОНЕТИКА.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.S20_PHONETICS_ADAPTER && window.S20_API,{timeout:10000});
    const result=await page.evaluate(async()=>{
      let speakClicks=0;
      document.getElementById('btnSpeak').addEventListener('click',()=>speakClicks++);
      const probe=window.S20_PHONETICS_ADAPTER.probe();
      const action=await window.S20_PHONETICS_ADAPTER.romanize({text:'Привет мир'});
      return {probe,action,speakClicks,discovered:window.SNG_EIR_ADAPTER.discoverDoorAdapters()};
    });
    assert.ok(['LOADING','READY'].includes(result.probe.status),'adapter reports a valid bundle readiness state');
    const s20 = result.discovered.find(x=>x.door_id==='s20');
    assert.ok(s20,'SNG discovery must list the S20 door adapter');
    assert.equal(s20.status,'READY');
    assert.equal(s20.capability.id,'singulyar.s20.phonetics.romanize.v1');
    assert.equal(result.action.status,'ROMANIZATION_CONFIRMED');
    assert.ok(result.action.romanized && result.action.romanized.length>0);
    assert.ok(result.action.syllables.length>0);
    assert.equal(result.action.tts_played,false);
    assert.equal(result.action.network_dispatch,false);
    assert.equal(result.speakClicks,0);
    assert.deepEqual(remoteRequests,[],'phonetic transformation must not call a remote service');
    console.log('PASS: S20 live door performs local romanization; no translation, audio playback or network dispatch');
    await context.close();
  }finally{
    if(browser) await browser.close();
    site.kill('SIGTERM');
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
