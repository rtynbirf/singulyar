'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function main(){
  const site=spawn('python3',['-m','http.server','8835','--bind','127.0.0.1','--directory',process.cwd()],{stdio:'ignore'});
  let browser;
  try{
    let ready=false;
    for(let i=0;i<60;i++){
      try{const r=await fetch('http://127.0.0.1:8835/СИНГУЛЯР_24_ПОЧТА.html');if(r.ok){ready=true;break;}}catch(_){}
      await pause(200);
    }
    assert.ok(ready,'S24 static page did not start');
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({serviceWorkers:'block'});
    const page=await context.newPage();
    await page.goto('http://127.0.0.1:8835/СИНГУЛЯР_24_ПОЧТА.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.K24 && window.S24_DRAFT_ADAPTER,{timeout:10000});
    const result=await page.evaluate(async()=>{
      let composeClicks=0,sendClicks=0;
      document.getElementById('btnНаписать').addEventListener('click',()=>composeClicks++);
      document.getElementById('btnОтправить').addEventListener('click',()=>sendClicks++);
      const before=window.K24.письма().length;
      const probe=window.S24_DRAFT_ADAPTER.probe();
      const action=await window.S24_DRAFT_ADAPTER.prepareDraft({
        to:'test@singulyar',subject:'S24 adapter probe',body:'This is a non-sending adapter probe.'
      });
      return {probe,action,before,after:window.K24.письма().length,composeClicks,sendClicks,identity:window.K24.я(),discovered:window.SNG_EIR_ADAPTER.discoverDoorAdapters()};
    });
    const s24=result.discovered.find(x=>x.door_id==='s24');
    assert.ok(s24,'SNG discovery must list the S24 door adapter');
    assert.equal(s24.status,'READY');
    assert.equal(s24.capability.id,'singulyar.s24.mail.draft.v1');
    assert.equal(result.probe.status,'READY');
    assert.equal(result.action.status,'NEEDS_IDENTITY');
    assert.equal(result.identity,null);
    assert.equal(result.before,result.after,'no draft may be created without an existing identity');
    assert.equal(result.composeClicks,0,'adapter must not open compose when identity is absent');
    assert.equal(result.sendClicks,0,'adapter must never invoke send');
    console.log('PASS: S24 live door probe READY; draft action fails closed without identity; send untouched');
    await context.close();
  }finally{
    if(browser) await browser.close();
    site.kill('SIGTERM');
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
