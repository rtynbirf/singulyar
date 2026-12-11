'use strict';
// Executed in CI with real Chromium; two pages exercise the deployed page's actual WebRTC bridge.
const assert=require('node:assert/strict');
const path=require('node:path');
const http=require('node:http');
const fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
const root=path.resolve(__dirname,'../../../../');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json'};
const server=http.createServer((req,res)=>{
  let pathname;
  try{pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);}catch{res.writeHead(400).end();return;}
  const file=path.resolve(root,'.'+pathname);
  if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
  fs.readFile(file,(err,data)=>{if(err){res.writeHead(404).end('not found');return;}res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});res.end(data);});
});
(async()=>{
 let browser;
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const context=await browser.newContext();
  const errors=[];
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  const url='http://127.0.0.1:'+server.address().port+'/СИНГУЛЯР_43_ЕДИНОЕ_ОКНО_КОММУНИКАЦИИ.html';
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.SingulyarDeviceIO,{timeout:15000});
  assert.equal(await page.locator('#общение-доступно').count(),1);
  assert.equal(await page.locator('#sngCompose').count(),1);
  const capabilities=await page.evaluate(()=>window.SingulyarDeviceIO.capabilities);
  assert.equal(capabilities.semanticText,true);
  assert.equal(capabilities.physicalBrailleDriver,false,'must not claim an unimplemented physical Braille driver');
  assert.equal(await page.locator('#sngAccessibleOutput').getAttribute('aria-live'),'polite');
  console.log('PASS actual ·55 page boots; semantic output is live and physical Braille capability is reported honestly');
  assert.equal(typeof capabilities.speechOut,'boolean');
  assert.equal(typeof capabilities.speechIn,'boolean');
  await page.locator('#sngCompose').fill('Проверка голосового вывода');
  await page.locator('#sngSpeak').click();
  if(!capabilities.speechOut)assert.match(await page.locator('#sngDeviceStatus').innerText(),/не поддерживается|скринридер/i);
  else assert.match(await page.locator('#sngDeviceStatus').innerText(),/озвучивание|голос/i);
  console.log('PASS voice output capability is detected and its supported/unavailable path is user-visible');
  const firstAac=page.locator('[data-aac]').first();
  await firstAac.focus();
  await page.keyboard.press('Enter');
  assert.ok((await page.locator('#sngCompose').inputValue()).length>0);
  assert.ok((await page.locator('#sngAccessibleOutput').innerText()).length>0);
  await page.locator('#sngAacCategory').selectOption('needs');
  await page.locator('#sngAacNewText').fill('Мне нужна вода.');
  await page.locator('#sngAacAdd').click();
  assert.equal(await page.locator('#sngAacPhrases button').count(),1);
  await page.locator('#sngAacPhrases button').click();
  assert.equal(await page.locator('#sngCompose').inputValue(),'Мне нужна вода.');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.SingulyarDeviceIO);
  await page.locator('#sngAacCategory').selectOption('needs');
  assert.equal(await page.locator('#sngAacPhrases button').count(),1,'personal AAC phrase persists locally');
  console.log('PASS AAC keyboard use, category filtering, personal phrase save and local persistence');
  await page.locator('#sngAacSequenceAdd').click();
  await page.locator('[data-aac]').nth(1).click();
  await page.locator('#sngAacSequenceAdd').click();
  assert.equal(await page.locator('#sngAacSequence li').count(),2);
  await page.locator('#sngAacSequenceUse').click();
  assert.equal(await page.locator('#sngCompose').inputValue(),'Мне нужна вода. Нет, спасибо.');
  console.log('PASS AAC phrase sequences can be composed and placed into the editable message');
  await page.locator('[data-output="braille"]').click();
  await page.locator('#sngCompose').fill('Проверка Брайль-совместимого текста');
  await page.locator('#sngShowMessage').click();
  assert.equal(await page.locator('#sngAccessibleOutput').innerText(),'Проверка Брайль-совместимого текста');
  assert.match(await page.locator('#sngDeviceStatus').innerText(),/скринридер|Брайль/i);
  console.log('PASS semantic live output exposes text to screen-reader/Braille path');
  await page.locator('[data-output="text"]').click();
  await page.locator('#sngCompose').fill('Это локальная проверка');
  await page.locator('#sngShowMessage').click();
  assert.match(await page.locator('#sngDeviceStatus').innerText(),/локально|подготовлено/i);
  console.log('PASS user can switch representation; display does not claim delivery');
  assert.equal(await page.locator('#sngPeerSend').isDisabled(),true);
  assert.equal(await page.locator('#sngPeerPanel').count(),1);
  console.log('PASS peer send is initially blocked pending live channel and manual fingerprint confirmation');

  // Two real browser pages, two RTCPeerConnections, actual ICE + DTLS + DataChannel.
  const peer=await context.newPage();
  peer.on('pageerror',e=>errors.push('peer: '+e.message));
  await peer.goto(url,{waitUntil:'domcontentloaded'});
  await peer.waitForFunction(()=>!!window.SingulyarDeviceIO);
  await page.locator('#sngPeerOffer').click();
  await page.waitForFunction(()=>document.querySelector('#sngPeerSdp').value.startsWith('v=0'),{timeout:25000});
  const offer=await page.locator('#sngPeerSdp').inputValue();
  await peer.locator('#sngPeerSdp').fill(offer);
  await peer.locator('#sngPeerAnswer').click();
  await peer.waitForFunction(()=>document.querySelector('#sngPeerSdp').value.startsWith('v=0')&&document.querySelector('#sngPeerSdp').value.includes('a=fingerprint:'),{timeout:25000});
  const answer=await peer.locator('#sngPeerSdp').inputValue();
  await page.locator('#sngPeerSdp').fill(answer);
  await page.locator('#sngPeerApply').click();
  await page.waitForFunction(()=>document.querySelector('#sngPeerStatus').innerText.includes('connected'),{timeout:30000});
  await peer.waitForFunction(()=>document.querySelector('#sngPeerStatus').innerText.includes('открыт'),{timeout:30000});
  assert.equal(await page.locator('#sngPeerSend').isDisabled(),true);
  // A checkbox alone must never authorize a peer: the independently exchanged
  // SHA-256 value must match the remote DTLS certificate on each endpoint.
  const fp=(sdp)=>(sdp.match(/a=fingerprint:sha-256 ([A-F0-9:]+)/i)||[])[1];
  await page.locator('#sngPeerExpectedFingerprint').fill(fp(answer));
  await peer.locator('#sngPeerExpectedFingerprint').fill(fp(offer));
  await page.locator('#sngPeerVerified').check();
  await peer.locator('#sngPeerVerified').check();
  assert.equal(await page.locator('#sngPeerSend').isDisabled(),false);
  await page.locator('#sngPeerExpectedFingerprint').fill('00:00');
  assert.equal(await page.locator('#sngPeerSend').isDisabled(),true,'mismatched fingerprint must block sending');
  await page.locator('#sngPeerExpectedFingerprint').fill(fp(answer));
  assert.equal(await page.locator('#sngPeerSend').isDisabled(),false);
  await page.locator('#sngCompose').fill('Сообщение между двумя браузерными устройствами');
  await page.locator('#sngPeerSend').click();
  await peer.waitForFunction(()=>document.querySelector('#sngAccessibleOutput').innerText==='Сообщение между двумя браузерными устройствами',{timeout:10000});
  assert.match(await page.locator('#sngPeerStatus').innerText(),/передано в открытый прямой канал/);
  console.log('PASS two isolated browser peers establish real WebRTC DataChannel and exchange a message after fingerprint gate');
  assert.deepEqual(errors,[],'Browser errors: '+errors.join(' | '));
  console.log('PASS no uncaught browser errors');
 }finally{
  if(browser)await browser.close();
  await new Promise(r=>server.close(r));
 }
})().catch(e=>{console.error(e.stack||e);process.exit(1);});
