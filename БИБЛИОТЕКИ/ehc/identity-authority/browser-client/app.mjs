import {createHumanActionProofClient} from '../client/human-action-proof-client.mjs';
import {createWebCryptoEd25519Signer} from '../client/webcrypto-device-signer.mjs';

const $=id=>document.getElementById(id);
function openKeyDb(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open('ehc-device-key-vault',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('keys');
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
}
async function loadPrivateKey(keyId){
 const db=await openKeyDb();
 try{return await new Promise((resolve,reject)=>{
  const req=db.transaction('keys','readonly').objectStore('keys').get(keyId);
  req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);
 });}finally{db.close();}
}
async function post(endpoint,path,payload){
 const response=await fetch(new URL(path,endpoint),{method:'POST',headers:{'content-type':'application/json'},cache:'no-store',redirect:'error',credentials:'omit',body:JSON.stringify(payload)});
 const data=await response.json().catch(()=>({error:'NON_JSON_RESPONSE'}));
 if(!response.ok)throw new Error(data.error||'HTTP_'+response.status);
 return data;
}
function show(value){$('result').textContent=typeof value==='string'?value:JSON.stringify(value,null,2);}
$('acceptance').addEventListener('submit',async event=>{
 event.preventDefault();const button=$('run');button.disabled=true;show('Проверка ключа устройства…');
 try{
  const form=new FormData(event.currentTarget),v=Object.fromEntries(form.entries());
  const endpoint=new URL(v.endpoint);if(endpoint.protocol!=='https:')throw new Error('Для acceptance разрешён только HTTPS.');
  const privateKey=await loadPrivateKey(v.keyId);
  const signer=createWebCryptoEd25519Signer({privateKey,keyId:v.keyId});
  const scopes=v.scopes.split(',').map(x=>x.trim()).filter(Boolean);
  if(!scopes.length||new Set(scopes).size!==scopes.length)throw new Error('Scopes пусты или содержат дубликаты.');
  const client=createHumanActionProofClient({
   actorId:v.actorId,deviceId:v.deviceId,keyId:v.keyId,signer,
   requestChallenge:context=>post(endpoint,'/v1/human-action/challenges',context),
   confirmAction:async context=>window.confirm(
    'Подтвердите действие EHC\n\n'+
    'Действие: '+context.action+'\nПолучатель: '+context.recipientId+
    '\nЦель: '+context.purpose+'\nScopes: '+context.scopes.join(', ')+
    '\nPlan digest: '+context.planDigest+'\n\nРазрешить?'
   )
  });
  const proof=await client.createProof({action:v.action,planDigest:v.planDigest,recipientId:v.recipientId,purpose:v.purpose,scopes});
  show({stage:'proof_created_locally',proof:'signature included; not yet verified'});
  const receipt=await post(endpoint,'/v1/human-action/verify',proof);
  if(receipt.status!=='VALID')throw new Error('Identity Authority did not validate the proof.');
  show({stage:'identity_proof_verified',receipt,warning:'Это подтверждает подпись зарегистрированного ключа и challenge. Не является само по себе доказательством биометрического присутствия, записью ConsentAuthority или выполнением TTS.'});
 }catch(error){show({stage:'FAILED_CLOSED',error:String(error?.message||error)});}
 finally{button.disabled=false;}
});
