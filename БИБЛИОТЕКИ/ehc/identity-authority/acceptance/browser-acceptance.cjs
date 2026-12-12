'use strict';
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const origin='https://client.ehc.localhost';
const identity='https://identity.ehc.localhost';
const gateway='https://gateway.ehc.localhost';
const actorId='person:ehc-playwright';
const deviceId='device:ehc-playwright';
const keyId='ehc-playwright-device-key';
const recipientId='recipient:ehc-acceptance';
const enrollmentToken=process.env.EHC_ENROLLMENT_TOKEN;
const check=(condition,label)=>{if(!condition)throw new Error('FAIL '+label);console.log('PASS '+label);};
if(!enrollmentToken)throw new Error('EHC_ENROLLMENT_TOKEN required');

(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required','--enable-speech-dispatcher']});
 const cdp=await browser.newBrowserCDPSession();
 const browserCommandLine=await cdp.send('Browser.getBrowserCommandLine');
 check(browserCommandLine.arguments.includes('--enable-speech-dispatcher'),'Chromium command line enables native Speech Dispatcher');
 await cdp.detach();
 try{
  const context=await browser.newContext();
  const page=await context.newPage();
  const errors=[],failedModules=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',message=>{if(message.type()==='error')errors.push('console: '+message.text());});
  page.on('response',response=>{if(response.url().startsWith(origin)&&response.url().endsWith('.mjs')&&response.status()>=400)failedModules.push(response.url()+' HTTP '+response.status());});
  const clientResponse=await page.goto(origin,{waitUntil:'networkidle'});
  check(clientResponse?.status()===200,'browser client page served over trusted HTTPS');
  check(await page.locator('form#acceptance').count()===1,'browser acceptance form is present');
  check(failedModules.length===0,'browser application modules loaded without HTTP errors: '+failedModules.join(', '));
  const speechVoiceCount=await page.evaluate(async()=>{
   const synth=window.speechSynthesis;
   let voices=synth.getVoices();
   if(!voices.length){
    await Promise.race([new Promise(resolve=>synth.addEventListener('voiceschanged',resolve,{once:true})),new Promise(resolve=>setTimeout(resolve,5000))]);
    voices=synth.getVoices();
   }
   return voices.length;
  });
  check(speechVoiceCount>0,'Chromium loaded native Speech Dispatcher voices ('+speechVoiceCount+')');
  const enrollment=await page.evaluate(async({identity,actorId,deviceId,keyId,token})=>{
   // Generate the device key inside Chromium. The private key is never exported
   // or handed to the Node.js runner; IndexedDB stores the non-extractable CryptoKey.
   const pair=await crypto.subtle.generateKey({name:'Ed25519'},false,['sign','verify']);
   if(pair.privateKey.extractable!==false)throw new Error('DEVICE_PRIVATE_KEY_MUST_BE_NON_EXTRACTABLE');
   const publicDer=new Uint8Array(await crypto.subtle.exportKey('spki',pair.publicKey));
   let binary='';for(const byte of publicDer)binary+=String.fromCharCode(byte);
   const publicPem='-----BEGIN PUBLIC KEY-----\n'+btoa(binary)+'\n-----END PUBLIC KEY-----';
   const response=await fetch(identity+'/v1/device-credentials/enroll',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({actorId,deviceId,keyId,publicKeyPem:publicPem})});
   const body=await response.json();
   if(!response.ok)throw new Error('ENROLL_'+response.status+': '+JSON.stringify(body));
   const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('ehc-device-key-vault',1);req.onupgradeneeded=()=>req.result.createObjectStore('keys');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   await new Promise((resolve,reject)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').put(pair.privateKey,keyId);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
   db.close();
   return {envelope:body,privateKeyExtractable:pair.privateKey.extractable,privateKeyType:pair.privateKey.type};
  },{identity,actorId,deviceId,keyId,token:enrollmentToken});
  check(enrollment.privateKeyExtractable===false&&enrollment.privateKeyType==='private','device Ed25519 private key generated inside Chromium and never exported');
  const enrollmentEnvelope=enrollment.envelope;
  check(enrollmentEnvelope.credential.status==='active','real Identity Authority device enrollment and issuer-signed credential');
  await page.locator('[name=identityEndpoint]').fill(identity);
  await page.locator('[name=gatewayEndpoint]').fill(gateway);
  await page.locator('[name=actorId]').fill(actorId);
  await page.locator('[name=deviceId]').fill(deviceId);
  await page.locator('[name=keyId]').fill(keyId);
  await page.locator('[name=recipientId]').fill(recipientId);
  await page.locator('[name=language]').fill('en-US');
  await page.locator('[name=text]').fill('EHC local acceptance test. Speech synthesis is now running.');
  let confirmSeen=false, declineSeen=false, acceptConfirmation=true, executeRequest=null, executeResponsePromise=null, executionRequestCount=0;
  page.on('request',request=>{if(request.url()===gateway+'/v1/ehc/execute'&&request.method()==='POST'){executeRequest=request.postDataJSON();executionRequestCount++;}});
  page.on('response',response=>{if(response.url()===gateway+'/v1/ehc/execute'&&response.request().method()==='POST')executeResponsePromise=response.json();});
  page.on('dialog',async dialog=>{if(dialog.type()==='confirm'){if(acceptConfirmation){confirmSeen=true;await dialog.accept();}else{declineSeen=true;await dialog.dismiss();}}else await dialog.dismiss();});
  await page.locator('#run').click();
  const ttsCompleted=await page.waitForFunction(()=>document.querySelector('#result')?.textContent.includes('tts_completed'),null,{timeout:30000}).then(()=>true).catch(()=>false);
  if(!ttsCompleted){
   const resultText=await page.locator('#result').textContent();
   const browserSpeech=await page.evaluate(()=>({supported:'speechSynthesis'in window,voices:('speechSynthesis'in window)?speechSynthesis.getVoices().map(v=>({name:v.name,lang:v.lang,voiceURI:v.voiceURI,default:v.default,localService:v.localService})):[],speaking:('speechSynthesis'in window)?speechSynthesis.speaking:false,pending:('speechSynthesis'in window)?speechSynthesis.pending:false,paused:('speechSynthesis'in window)?speechSynthesis.paused:false}));
   console.error('TTS_DIAGNOSTIC '+JSON.stringify({resultText,browserSpeech,confirmSeen,executeRequestReceived:!!executeRequest,executionRequestCount,errors},null,2));
  }
  check(ttsCompleted,'browser speechSynthesis start and completion reported');
  check(confirmSeen,'real browser window.confirm accepted by Playwright dialog handler');
  const result=await page.locator('#result').textContent();
  check(result.includes('UNTRUSTED_CLIENT_TELEMETRY')||result.includes('CLIENT_REPORTED_ONLY_NOT_INDEPENDENTLY_ATTESTED'),'TTS evidence explicitly classified as client telemetry');
  const executeResponse=await executeResponsePromise;
  check(executeResponse?.assurance?.humanPresence==='NOT_ATTESTED'&&executeResponse?.assurance?.ttsExecution==='CLIENT_REPORTED_ONLY','Gateway explicitly does not attest human presence or acoustic TTS');
  check(errors.length===0,'no uncaught browser exceptions: '+errors.join(' | '));
  check(executeRequest?.proof?.challengeId,'browser submitted challenge-bound HumanActionProof');
  await page.reload({waitUntil:'networkidle'});
  const persistedKey=await page.evaluate(async keyId=>{
   const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('ehc-device-key-vault',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   try{return await new Promise((resolve,reject)=>{const req=db.transaction('keys','readonly').objectStore('keys').get(keyId);req.onsuccess=()=>resolve(req.result?{present:true,extractable:req.result.extractable,type:req.result.type}:{present:false});req.onerror=()=>reject(req.error);});}
   finally{db.close();}
  },keyId);
  check(persistedKey.present&&persistedKey.extractable===false&&persistedKey.type==='private','non-extractable device key survives browser reload in IndexedDB');
  const replay=await page.evaluate(async({gateway,payload})=>{const response=await fetch(gateway+'/v1/ehc/execute',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});return {status:response.status,body:await response.json()};},{gateway,payload:executeRequest});
  check(replay.status===403||replay.status===410,'replayed HumanActionProof rejected by live Gateway/Identity Authority');

  const compose='БИБЛИОТЕКИ/ehc/identity-authority/deploy/local/docker-compose.yml';
  const readJson=(service,path)=>JSON.parse(execFileSync('docker',['compose','-f',compose,'exec','-T',service,'node','-e',"process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8'))",path],{encoding:'utf8'}));
  const executionBefore=readJson('gateway','/data/execution.json');
  check(executionBefore.events.some(e=>e.type==='browser_tts_authorized'),'gateway persisted authorization event');
  check(executionBefore.events.some(e=>e.type==='browser_tts_client_report'&&e.event==='started'),'gateway persisted TTS-start receipt');
  check(executionBefore.events.some(e=>e.type==='browser_tts_client_report'&&e.event==='completed'),'gateway persisted TTS-completion receipt');
  const consentBefore=readJson('gateway','/data/consent.json');
  check(consentBefore.events.some(e=>e.type==='consent_record'&&e.record.decision==='granted'),'ConsentAuthority persisted exact grant');
  const challengesBefore=readJson('identity','/data/challenges.json');
  check(!challengesBefore[executeRequest.proof.challengeId],'Identity Authority consumed the one-time HumanActionProof challenge');
  const replayHash=createHash('sha256').update(actorId+'\0'+deviceId+'\0'+executeRequest.proof.nonce).digest('hex');
  const replayMarkerPath='/data/replay/'+replayHash+'.used';
  const replayMarker=readJson('gateway',replayMarkerPath);
  check(replayMarker.proofId===executeRequest.proof.proofId,'Gateway persisted the proof-specific one-time replay marker');
  execFileSync('docker',['compose','-f',compose,'restart','identity','gateway'],{stdio:'inherit'});
  const waitForHealth=service=>{const port=service==='identity'?'8080':'8081';for(let i=0;i<60;i++){try{execFileSync('docker',['compose','-f',compose,'exec','-T',service,'node','-e',"fetch('http://127.0.0.1:"+port+"/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],{stdio:'ignore'});return;}catch{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);}}throw new Error(service+'_RESTART_HEALTH_TIMEOUT');};
  waitForHealth('identity');waitForHealth('gateway');
  const credentialsAfter=readJson('identity','/data/credentials.json');
  check(credentialsAfter[actorId+'\0'+deviceId]?.status==='active','device credential survives Identity Authority restart');
  const challengesAfter=readJson('identity','/data/challenges.json');
  check(!challengesAfter[executeRequest.proof.challengeId],'consumed HumanActionProof challenge remains consumed after Identity Authority restart');
  const replayMarkerAfter=readJson('gateway',replayMarkerPath);
  check(replayMarkerAfter.proofId===executeRequest.proof.proofId,'proof-specific replay marker survives Gateway restart');
  const executionAfter=readJson('gateway','/data/execution.json');
  check(executionAfter.events.length===executionBefore.events.length,'execution journal survives Gateway restart');
  const consentAfter=readJson('gateway','/data/consent.json');
  check(consentAfter.events.length===consentBefore.events.length,'ConsentAuthority journal survives Gateway restart');
  const requestsBeforeDecline=executionRequestCount;
  acceptConfirmation=false;
  await page.locator('[name=identityEndpoint]').fill(identity);
  await page.locator('[name=gatewayEndpoint]').fill(gateway);
  await page.locator('[name=actorId]').fill(actorId);
  await page.locator('[name=deviceId]').fill(deviceId);
  await page.locator('[name=keyId]').fill(keyId);
  await page.locator('[name=recipientId]').fill(recipientId);
  await page.locator('[name=language]').fill('en-US');
  await page.locator('[name=text]').fill('This speech request must be denied.');
  await page.locator('#run').click();
  await page.waitForFunction(()=>document.querySelector('#result')?.textContent.includes('FAILED_CLOSED'),null,{timeout:15000});
  check(declineSeen,'real browser window.confirm denial observed');
  check(executionRequestCount===requestsBeforeDecline,'declined consent never reached Execution Gateway');
  console.log(JSON.stringify({result:'EHC150_BROWSER_ACCEPTANCE_PASS',checks:'all assertions passed',identity:'real HTTP service',gateway:'real HTTP service',browser:'Chromium',humanAction:'window.confirm accepted',tts:'browser SpeechSynthesis API events',assurance:'client telemetry only; no acoustic/human-hearing attestation'},null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
