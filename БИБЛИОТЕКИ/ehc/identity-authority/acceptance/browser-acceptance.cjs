'use strict';
const { chromium } = require('playwright');
const { generateKeyPairSync } = require('node:crypto');
const { execFileSync } = require('node:child_process');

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
 const pair=generateKeyPairSync('ed25519');
 const privateDer=pair.privateKey.export({type:'pkcs8',format:'der'});
 const publicPem=pair.publicKey.export({type:'spki',format:'pem'});
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
 try{
  const context=await browser.newContext({ignoreHTTPSErrors:true});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(origin,{waitUntil:'networkidle'});
  const enrollment=await page.evaluate(async({identity,actorId,deviceId,keyId,publicPem,token,privateDer})=>{
   const response=await fetch(identity+'/v1/device-credentials/enroll',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({actorId,deviceId,keyId,publicKeyPem:publicPem})});
   const body=await response.json();
   if(!response.ok)throw new Error('ENROLL_'+response.status+': '+JSON.stringify(body));
   const key=await crypto.subtle.importKey('pkcs8',new Uint8Array(privateDer),{name:'Ed25519'},false,['sign']);
   const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('ehc-device-key-vault',1);req.onupgradeneeded=()=>req.result.createObjectStore('keys');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   await new Promise((resolve,reject)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').put(key,keyId);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
   db.close();
   return body;
  },{identity,actorId,deviceId,keyId,publicPem,token:enrollmentToken,privateDer:Array.from(privateDer)});
  check(enrollment.credential.status==='active','real Identity Authority device enrollment and issuer-signed credential');
  await page.locator('[name=identityEndpoint]').fill(identity);
  await page.locator('[name=gatewayEndpoint]').fill(gateway);
  await page.locator('[name=actorId]').fill(actorId);
  await page.locator('[name=deviceId]').fill(deviceId);
  await page.locator('[name=keyId]').fill(keyId);
  await page.locator('[name=recipientId]').fill(recipientId);
  await page.locator('[name=language]').fill('en-US');
  await page.locator('[name=text]').fill('EHC local acceptance test. Speech synthesis is now running.');
  let confirmSeen=false, executeRequest=null;
  page.on('request',request=>{if(request.url()===gateway+'/v1/ehc/execute'&&request.method()==='POST')executeRequest=request.postDataJSON();});
  page.on('dialog',async dialog=>{if(dialog.type()==='confirm'){confirmSeen=true;await dialog.accept();}else await dialog.dismiss();});
  await page.locator('#run').click();
  check(await page.waitForFunction(()=>document.querySelector('#result')?.textContent.includes('tts_completed'),null,{timeout:30000}).then(()=>true).catch(()=>false),'browser speechSynthesis start and completion reported');
  check(confirmSeen,'real browser window.confirm accepted by Playwright dialog handler');
  const result=await page.locator('#result').textContent();
  check(result.includes('UNTRUSTED_CLIENT_TELEMETRY')||result.includes('CLIENT_REPORTED_ONLY_NOT_INDEPENDENTLY_ATTESTED'),'TTS evidence explicitly classified as client telemetry');
  check(errors.length===0,'no uncaught browser exceptions');
  check(executeRequest?.proof?.challengeId,'browser submitted challenge-bound HumanActionProof');
  const replay=await page.evaluate(async({gateway,payload})=>{const response=await fetch(gateway+'/v1/ehc/execute',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});return {status:response.status,body:await response.json()};},{gateway,payload:executeRequest});
  check(replay.status===403||replay.status===410,'replayed HumanActionProof rejected by live Gateway/Identity Authority');

  const compose='БИБЛИОТЕКИ/ehc/identity-authority/deploy/local/docker-compose.yml';
  const readJson=service=>JSON.parse(execFileSync('docker',['compose','-f',compose,'exec','-T',service,'node','-e',"process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8'))",service==='gateway'?'/data/execution.json':service==='gateway-consent'?'/data/consent.json':'/data/credentials.json'],{encoding:'utf8'}));
  const executionBefore=readJson('gateway');
  check(executionBefore.events.some(e=>e.type==='browser_tts_authorized'),'gateway persisted authorization event');
  check(executionBefore.events.some(e=>e.type==='browser_tts_client_report'&&e.event==='started'),'gateway persisted TTS-start receipt');
  check(executionBefore.events.some(e=>e.type==='browser_tts_client_report'&&e.event==='completed'),'gateway persisted TTS-completion receipt');
  const consentBefore=readJson('gateway-consent');
  check(consentBefore.events.some(e=>e.type==='consent_record'&&e.record.decision==='granted'),'ConsentAuthority persisted exact grant');
  execFileSync('docker',['compose','-f',compose,'restart','identity','gateway'],{stdio:'inherit'});
  await page.waitForTimeout(1500);
  const credentialsAfter=readJson('identity');
  check(credentialsAfter[actorId+'\0'+deviceId]?.status==='active','device credential survives Identity Authority restart');
  const executionAfter=readJson('gateway');
  check(executionAfter.events.length===executionBefore.events.length,'execution journal survives Gateway restart');
  const consentAfter=readJson('gateway-consent');
  check(consentAfter.events.length===consentBefore.events.length,'ConsentAuthority journal survives Gateway restart');
  console.log(JSON.stringify({result:'EHC150_BROWSER_ACCEPTANCE_PASS',checks:'all assertions passed',identity:'real HTTP service',gateway:'real HTTP service',browser:'Chromium',humanAction:'window.confirm accepted',tts:'browser SpeechSynthesis API events',assurance:'client telemetry only; no acoustic/human-hearing attestation'},null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
