import {createServer} from 'node:http';
import {createHash,createPrivateKey,createPublicKey,sign,verify,randomBytes,randomUUID} from 'node:crypto';
import {mkdir,readFile,open,rename} from 'node:fs/promises';
import {dirname,join} from 'node:path';

const PORT=Number(process.env.PORT||8080),DATA=process.env.EHC_DATA_DIR||'/data';
const ISSUER_ID=process.env.EHC_IDENTITY_ISSUER_KEY_ID,PRIVATE_PEM=process.env.EHC_IDENTITY_ISSUER_PRIVATE_KEY_PEM;
const ENROLLMENT_TOKEN=process.env.EHC_ENROLLMENT_TOKEN;
const ALLOWED_ORIGINS=new Set((process.env.EHC_ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean));
const MAX_BODY=16*1024;
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const b64=v=>Buffer.from(v).toString('base64');
const digest=v=>createHash('sha256').update(v).digest('hex');
const now=()=>Date.now();
if(!ISSUER_ID||!PRIVATE_PEM||!ENROLLMENT_TOKEN||ENROLLMENT_TOKEN.length<32)throw Error('EHC_IDENTITY_ISSUER_KEY_ID, EHC_IDENTITY_ISSUER_PRIVATE_KEY_PEM and a 32+ char EHC_ENROLLMENT_TOKEN are required');
const issuer=createPrivateKey(PRIVATE_PEM);
if(issuer.asymmetricKeyType!=='ed25519')throw Error('identity issuer key must be Ed25519');
const paths={credentials:join(DATA,'credentials.json'),challenges:join(DATA,'challenges.json'),proofs:join(DATA,'verified-proofs.json')};
async function read(path){try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}}
async function writeAtomic(path,value){await mkdir(dirname(path),{recursive:true});const tmp=path+'.tmp-'+randomUUID();const h=await open(tmp,'wx',0o600);try{await h.writeFile(JSON.stringify(value));await h.sync();}finally{await h.close();}await rename(tmp,path);}
async function locked(path,fn){await mkdir(dirname(path),{recursive:true});const lock=path+'.lock',deadline=now()+5000;let h;while(!h){try{h=await open(lock,'wx',0o600);await h.writeFile(String(now()));await h.sync();}catch(e){if(e.code!=='EEXIST')throw e;if(now()>deadline)throw Error('IDENTITY_STORE_LOCK_TIMEOUT');await new Promise(r=>setTimeout(r,25));}}try{return await fn();}finally{await h.close();const {unlink}=await import('node:fs/promises');await unlink(lock).catch(()=>{});}}
async function body(req){let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>MAX_BODY)throw Object.assign(Error('request too large'),{status:413});}try{return JSON.parse(raw||'{}');}catch{throw Object.assign(Error('invalid JSON'),{status:400});}}
function send(res,status,value){const raw=JSON.stringify(value);res.writeHead(status,{'content-type':'application/json; charset=utf-8','content-length':Buffer.byteLength(raw),'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(raw);}
function signed(credential){return {credential,signature:{algorithm:'Ed25519',keyId:ISSUER_ID,value:b64(sign(null,Buffer.from(canonical(credential)),issuer))}};}
function bearer(req){return req.headers.authorization==='Bearer '+ENROLLMENT_TOKEN;}
function validId(x){return typeof x==='string'&&/^[A-Za-z0-9._:@/-]{1,160}$/.test(x);}
const server=createServer(async(req,res)=>{try{
 const origin=req.headers.origin;
 if(origin&&ALLOWED_ORIGINS.has(origin)){res.setHeader('access-control-allow-origin',origin);res.setHeader('vary','Origin');res.setHeader('access-control-allow-methods','GET, POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type, authorization');}
 if(req.method==='OPTIONS'){if(origin&&!ALLOWED_ORIGINS.has(origin)){send(res,403,{error:'ORIGIN_NOT_ALLOWED'});return;}res.writeHead(204);res.end();return;}
 const url=new URL(req.url,'http://localhost');
 if(req.method==='GET'&&url.pathname==='/health'){send(res,200,{status:'ok',protocol:'EHC-IDENTITY-AUTHORITY/1.0',issuerKeyId:ISSUER_ID,storage:'persistent-volume-required'});return;}
 if(req.method==='POST'&&url.pathname==='/v1/device-credentials/enroll'){
  if(!bearer(req)){send(res,401,{error:'EHC_ENROLLMENT_UNAUTHORIZED'});return;}
  const input=await body(req);
  if(!validId(input.actorId)||!validId(input.deviceId)||!validId(input.keyId)||typeof input.publicKeyPem!=='string') {send(res,400,{error:'EHC_ENROLLMENT_INPUT_INVALID'});return;}
  const deviceKey=createPublicKey(input.publicKeyPem);if(deviceKey.asymmetricKeyType!=='ed25519'){send(res,400,{error:'EHC_DEVICE_KEY_MUST_BE_ED25519'});return;}
  const credential=await locked(paths.credentials,async()=>{const records=await read(paths.credentials),key=input.actorId+'\0'+input.deviceId;const previous=records[key];if(previous&&previous.status==='active'&&previous.keyId!==input.keyId){throw Object.assign(Error('active device already enrolled; revoke before key rotation'),{status:409});}
   const issuedAt=new Date(now()).toISOString(),expiresAt=new Date(now()+365*24*60*60*1000).toISOString();
   const c={protocol:'EHC-DEVICE-CREDENTIAL/1.0',credentialId:'ehc-device:'+randomUUID(),actorId:input.actorId,deviceId:input.deviceId,keyId:input.keyId,publicKeyPem:input.publicKeyPem,status:'active',issuedAt,expiresAt};
   records[key]=c;await writeAtomic(paths.credentials,records);return c;});
  send(res,201,signed(credential));return;
 }
 if(req.method==='POST'&&url.pathname==='/v1/device-credentials/revoke'){
  if(!bearer(req)){send(res,401,{error:'EHC_ENROLLMENT_UNAUTHORIZED'});return;}
  const input=await body(req);if(!validId(input.actorId)||!validId(input.deviceId)){send(res,400,{error:'EHC_IDENTITY_QUERY_INVALID'});return;}
  const credential=await locked(paths.credentials,async()=>{const records=await read(paths.credentials),key=input.actorId+'\\0'+input.deviceId,old=records[key];if(!old)throw Object.assign(Error('device credential not found'),{status:404});if(old.status==='revoked')return old;const next={...old,status:'revoked',revokedAt:new Date(now()).toISOString()};records[key]=next;await writeAtomic(paths.credentials,records);return next;});
  send(res,200,signed(credential));return;
 }
 if(req.method==='POST'&&url.pathname==='/v1/device-credentials/resolve'){
  const input=await body(req);if(!validId(input.actorId)||!validId(input.deviceId)){send(res,400,{error:'EHC_IDENTITY_QUERY_INVALID'});return;}
  const records=await read(paths.credentials),credential=records[input.actorId+'\0'+input.deviceId];
  if(!credential){send(res,404,{error:'EHC_DEVICE_NOT_ENROLLED'});return;}send(res,200,signed(credential));return;
 }
 if(req.method==='POST'&&url.pathname==='/v1/human-action/challenges'){
  const input=await body(req);if(!validId(input.actorId)||!validId(input.deviceId)||!validId(input.action)||!/^sha256:[0-9a-f]{64}$/.test(input.planDigest)||!validId(input.recipientId)||!validId(input.purpose)||!Array.isArray(input.scopes)||!input.scopes.length||input.scopes.some(x=>!validId(x))){send(res,400,{error:'EHC_CHALLENGE_CONTEXT_INVALID'});return;}
  const records=await read(paths.credentials),credential=records[input.actorId+'\0'+input.deviceId];if(!credential||credential.status!=='active'||Date.parse(credential.expiresAt)<=now()){send(res,403,{error:'EHC_DEVICE_CREDENTIAL_INVALID'});return;}
  const issuedAt=new Date(now()).toISOString(),expiresAt=new Date(now()+120000).toISOString();
  const challenge={protocol:'EHC-HUMAN-ACTION-CHALLENGE/1.0',challengeId:'ehc-challenge:'+randomUUID(),actorId:input.actorId,deviceId:input.deviceId,action:input.action,planDigest:input.planDigest,recipientId:input.recipientId,purpose:input.purpose,scopes:[...new Set(input.scopes)].sort(),nonce:b64(randomBytes(32)),issuedAt,expiresAt};
  await locked(paths.challenges,async()=>{const all=await read(paths.challenges);for(const [id,c] of Object.entries(all))if(Date.parse(c.expiresAt)<=now())delete all[id];all[challenge.challengeId]=challenge;await writeAtomic(paths.challenges,all);});
  send(res,201,challenge);return;
 }
 if(req.method==='POST'&&url.pathname==='/v1/human-action/verify'){
  const proof=await body(req);
  const required=['proofId','challengeId','actorId','deviceId','action','planDigest','recipientId','purpose','scopes','nonce','issuedAt','expiresAt','verifier','verificationRef'];
  if(proof.protocol!=='EHC-HUMAN-ACTION/1.0'||required.some(k=>proof[k]===undefined)||proof.signature?.algorithm!=='Ed25519'||proof.verifier!=='ehc-human-action-verifier/1.0'){send(res,400,{error:'EHC_HUMAN_ACTION_PROOF_INVALID'});return;}
  if(!/^sha256:[0-9a-f]{64}$/.test(proof.planDigest)||!Array.isArray(proof.scopes)||!proof.scopes.length||new Set(proof.scopes).size!==proof.scopes.length){send(res,400,{error:'EHC_HUMAN_ACTION_CONTEXT_INVALID'});return;}
  const issued=Date.parse(proof.issuedAt),expires=Date.parse(proof.expiresAt);if(!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now()+30000||expires<=now()||expires<=issued||expires-issued>300000){send(res,400,{error:'EHC_HUMAN_ACTION_TIME_INVALID'});return;}
  const records=await read(paths.credentials),credential=records[proof.actorId+'\\0'+proof.deviceId];
  if(!credential||credential.status!=='active'||Date.parse(credential.expiresAt)<=now()||credential.keyId!==proof.signature.keyId||proof.verificationRef!=='device-key:'+credential.keyId){send(res,403,{error:'EHC_DEVICE_CREDENTIAL_INVALID'});return;}
  const {signature,...payload}=proof;
  if(!verify(null,Buffer.from(canonical(payload)),createPublicKey(credential.publicKeyPem),Buffer.from(signature.value||'','base64'))){send(res,403,{error:'EHC_HUMAN_ACTION_SIGNATURE_INVALID'});return;}
  const challenge=await locked(paths.challenges,async()=>{const all=await read(paths.challenges),value=all[proof.challengeId];if(!value)return null;delete all[proof.challengeId];await writeAtomic(paths.challenges,all);return value;});
  if(!challenge||Date.parse(challenge.expiresAt)<=now()){send(res,410,{error:'EHC_CHALLENGE_EXPIRED_CONSUMED_OR_UNKNOWN'});return;}
  const fields=['actorId','deviceId','action','planDigest','recipientId','purpose','nonce','expiresAt'];
  if(fields.some(k=>challenge[k]!==proof[k])||challenge.scopes.length!==proof.scopes.length||challenge.scopes.some((s,i)=>s!==proof.scopes[i])){send(res,403,{error:'EHC_HUMAN_ACTION_CHALLENGE_MISMATCH'});return;}
  const receipt=await locked(paths.proofs,async()=>{const all=await read(paths.proofs);if(all[proof.proofId])throw Object.assign(Error('proof already verified'),{status:409});const r={protocol:'EHC-HUMAN-ACTION-VERIFICATION/1.0',proofId:proof.proofId,challengeId:proof.challengeId,actorId:proof.actorId,deviceId:proof.deviceId,action:proof.action,planDigest:proof.planDigest,recipientId:proof.recipientId,purpose:proof.purpose,scopes:[...proof.scopes],verificationMethod:'device-key-possession',humanPresence:'NOT_ATTESTED',verifiedAt:new Date(now()).toISOString(),issuerKeyId:ISSUER_ID};const envelope=signed(r);all[proof.proofId]=envelope;await writeAtomic(paths.proofs,all);return envelope;});
  send(res,200,receipt);return;
 }
 if(req.method==='POST'&&url.pathname==='/v1/human-action/challenges/consume'){
  const input=await body(req);if(!validId(input.challengeId)){send(res,400,{error:'EHC_CHALLENGE_ID_INVALID'});return;}
  const result=await locked(paths.challenges,async()=>{const all=await read(paths.challenges),c=all[input.challengeId];if(!c)return null;delete all[input.challengeId];await writeAtomic(paths.challenges,all);return c;});
  if(!result||Date.parse(result.expiresAt)<=now()){send(res,410,{error:'EHC_CHALLENGE_EXPIRED_OR_CONSUMED'});return;}
  send(res,200,result);return;
 }
 send(res,404,{error:'NOT_FOUND'});
 }catch(e){send(res,e.status||500,{error:e.message||'INTERNAL_ERROR'});}});
server.listen(PORT,'0.0.0.0',()=>process.stdout.write('EHC Identity Authority listening on '+PORT+'\n'));
