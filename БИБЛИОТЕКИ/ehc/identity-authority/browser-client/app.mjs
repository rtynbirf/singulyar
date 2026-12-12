import {createHumanActionProofClient} from '../modules/human-action-proof-client.mjs';
import {createWebCryptoEd25519Signer} from '../modules/webcrypto-device-signer.mjs';

const $=id=>document.getElementById(id);
function openKeyDb(){return new Promise((resolve,reject)=>{const req=indexedDB.open('ehc-device-key-vault',1);req.onupgradeneeded=()=>req.result.createObjectStore('keys');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function loadPrivateKey(keyId){const db=await openKeyDb();try{return await new Promise((resolve,reject)=>{const req=db.transaction('keys','readonly').objectStore('keys').get(keyId);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);});}finally{db.close();}}
async function post(endpoint,path,payload){const response=await fetch(new URL(path,endpoint),{method:'POST',headers:{'content-type':'application/json'},cache:'no-store',redirect:'error',credentials:'omit',body:JSON.stringify(payload)});const data=await response.json().catch(()=>({error:'NON_JSON_RESPONSE'}));if(!response.ok)throw new Error(data.error||'HTTP_'+response.status);return data;}
function show(value){$('result').textContent=typeof value==='string'?value:JSON.stringify(value,null,2);}
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
async function planDigest(plan){const bytes=new TextEncoder().encode(canonical(plan));const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));return 'sha256:'+Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('');}
function report(gateway,authorization,event,detail){return post(gateway,'/v1/ehc/receipt',{executionId:authorization.executionId,permit:authorization.permit,event,detail});}
function speakAuthorized(plan,authorization,gateway){
 return new Promise((resolve,reject)=>{
  if(!('speechSynthesis'in window)||typeof SpeechSynthesisUtterance==='undefined'){reject(new Error('BROWSER_TTS_UNAVAILABLE'));return;}
  const utterance=new SpeechSynthesisUtterance(plan.text);utterance.lang=plan.language;utterance.rate=plan.rate;utterance.pitch=plan.pitch;utterance.volume=plan.volume;
  if(plan.voiceURI){const voice=speechSynthesis.getVoices().find(v=>v.voiceURI===plan.voiceURI);if(!voice){reject(new Error('REQUESTED_TTS_VOICE_NOT_AVAILABLE'));return;}utterance.voice=voice;}
  let started=false,settled=false;
  utterance.onstart=async()=>{
   try{const receipt=await report(gateway,authorization,'started');if(receipt.status!=='RECORDED'&&receipt.status!=='DUPLICATE')throw new Error('START_RECEIPT_REJECTED');started=true;show({stage:'tts_started',executionId:authorization.executionId,receipt,evidence:'client-reported browser event'});}
   catch(error){speechSynthesis.cancel();if(!settled){settled=true;reject(error);}}
  };
  utterance.onend=async()=>{
   if(settled)return;settled=true;
   try{if(!started)throw new Error('TTS_END_WITHOUT_START_RECEIPT');const receipt=await report(gateway,authorization,'completed');show({stage:'tts_completed',executionId:authorization.executionId,receipt,assurance:'CLIENT_REPORTED_ONLY_NOT_INDEPENDENTLY_ATTESTED'});resolve(receipt);}
   catch(error){reject(error);}
  };
  utterance.onerror=async event=>{
   if(settled)return;settled=true;
   try{if(started)await report(gateway,authorization,'error',String(event.error||'speech synthesis error'));}catch{}
   reject(new Error('BROWSER_TTS_ERROR: '+String(event.error||'unknown')));
  };
  speechSynthesis.cancel();speechSynthesis.speak(utterance);
 });
}
$('acceptance').addEventListener('submit',async event=>{
 event.preventDefault();const button=$('run');button.disabled=true;show('Проверка ключа устройства и построение плана…');
 try{
  const v=Object.fromEntries(new FormData(event.currentTarget).entries());
  const identity=new URL(v.identityEndpoint),gateway=new URL(v.gatewayEndpoint);
  if(identity.protocol!=='https:'||gateway.protocol!=='https:')throw new Error('Для acceptance разрешён только HTTPS.');
  if(!v.text.trim()||v.text.length>12000)throw new Error('Текст сообщения пуст или превышает лимит.');
  if(!v.language.trim())throw new Error('Язык TTS обязателен.');
  const scopes=['speech'];
  const plan={protocol:'EHC-BROWSER-TTS-PLAN/1.0',requestId:crypto.randomUUID(),actorId:v.actorId,deviceId:v.deviceId,
   recipientId:v.recipientId,purpose:'speech-output',text:v.text,language:v.language,voiceURI:v.voiceURI.trim()||null,
   scopes,rate:1,pitch:1,volume:1};
  const digest=await planDigest(plan),privateKey=await loadPrivateKey(v.keyId);
  const signer=createWebCryptoEd25519Signer({privateKey,keyId:v.keyId});
  const client=createHumanActionProofClient({actorId:v.actorId,deviceId:v.deviceId,keyId:v.keyId,signer,
   requestChallenge:context=>post(identity,'/v1/human-action/challenges',context),
   confirmAction:async context=>window.confirm('Разрешить озвучивание сообщения?\n\nПолучатель: '+context.recipientId+
    '\nЦель: '+context.purpose+'\nScopes: '+context.scopes.join(', ')+'\nDigest: '+context.planDigest+
    '\n\nТекст сообщения:\n'+plan.text)});
  const proof=await client.createProof({action:'grant_own_consent',planDigest:digest,recipientId:plan.recipientId,purpose:plan.purpose,scopes});
  show({stage:'proof_created_locally',planDigest:digest,next:'consent authority verification'});
  const result=await post(gateway,'/v1/ehc/execute',{plan,proof});
  if(result.protocol!=='EHC-BROWSER-TTS-AUTHORIZATION/1.0'||result.status!=='AUTHORIZED')throw new Error('EXECUTION_NOT_AUTHORIZED');
  show({stage:'consent_granted_execution_authorized',executionId:result.authorization.executionId,consent:result.consent,
   assurance:result.assurance,next:'browser speechSynthesis'});
  await speakAuthorized(plan,result.authorization,gateway);
 }catch(error){show({stage:'FAILED_CLOSED',error:String(error?.message||error)});}
 finally{button.disabled=false;}
});
