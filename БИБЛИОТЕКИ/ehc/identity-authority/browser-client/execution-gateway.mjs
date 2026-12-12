import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdir,open,readFile,rename,unlink,stat} from 'node:fs/promises';
import {dirname} from 'node:path';

const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const digest=v=>'sha256:'+createHash('sha256').update(canonical(v)).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function withLock(path,fn,{timeoutMs=5000,staleMs=30000}={}){
 await mkdir(dirname(path),{recursive:true});const lockPath=path+'.lock',deadline=Date.now()+timeoutMs;let h;
 while(!h){try{h=await open(lockPath,'wx',0o600);await h.writeFile(String(Date.now()));await h.sync();}
  catch(e){if(e.code!=='EEXIST')throw e;try{const s=await stat(lockPath);if(Date.now()-s.mtimeMs>staleMs){await unlink(lockPath);continue;}}catch{}if(Date.now()>deadline)throw Error('EHC_EXECUTION_JOURNAL_LOCK_TIMEOUT');await sleep(20);}}
 try{return await fn();}finally{await h.close();await unlink(lockPath).catch(()=>{});}
}
async function readJournal(path){try{const x=JSON.parse(await readFile(path,'utf8'));if(!Array.isArray(x.events))throw Error('EHC_EXECUTION_JOURNAL_INVALID');let previous='0'.repeat(64);for(const event of x.events){const {hash:eventHash,...payload}=event;if(payload.previousHash!==previous||createHash('sha256').update(canonical(payload)).digest('hex')!==eventHash)throw Error('EHC_EXECUTION_JOURNAL_HASH_CHAIN_INVALID');previous=eventHash;}return x;}catch(e){if(e.code==='ENOENT')return {protocol:'EHC-BROWSER-EXECUTION-JOURNAL/1.0',events:[]};throw e;}}
async function append(path,event){return withLock(path,async()=>{const j=await readJournal(path);const previousHash=j.events.at(-1)?.hash||'0'.repeat(64);const payload={...event,previousHash};const hash=createHash('sha256').update(canonical(payload)).digest('hex');j.events.push({...payload,hash});const tmp=path+'.tmp-'+randomUUID();const h=await open(tmp,'wx',0o600);try{await h.writeFile(JSON.stringify(j));await h.sync();}finally{await h.close();}await rename(tmp,path);return hash;});}
async function readBody(req,maxBytes){let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>maxBytes)throw Object.assign(Error('REQUEST_TOO_LARGE'),{status:413});}try{return JSON.parse(raw||'{}');}catch{throw Object.assign(Error('INVALID_JSON'),{status:400});}}
function send(res,status,value){const raw=JSON.stringify(value);res.writeHead(status,{'content-type':'application/json; charset=utf-8','content-length':Buffer.byteLength(raw),'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(raw);}
function validString(v,max=512){return typeof v==='string'&&v.length>0&&v.length<=max;}
const SCOPES=new Set(['speech']);

export function createEhcBrowserExecutionGateway({identityProvider,consentAuthority,journalPath,allowedOrigins=[],clock=()=>Date.now(),maxTextLength=12000,permitTtlMs=60000}={}){
 if(!identityProvider||typeof identityProvider.verifyHumanAction!=='function')throw new TypeError('production IdentityProvider required');
 if(!consentAuthority||typeof consentAuthority.grant!=='function'||typeof consentAuthority.authorizeAndRun!=='function')throw new TypeError('durable ConsentAuthority required');
 if(typeof journalPath!=='string'||!journalPath)throw new TypeError('durable execution journal path required');
 const origins=new Set(allowedOrigins);
 async function handle(req,res){
  try{
   const origin=req.headers.origin;
   if(origin&&origins.has(origin)){res.setHeader('access-control-allow-origin',origin);res.setHeader('vary','Origin');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');}
   if(req.method==='OPTIONS'){if(origin&&!origins.has(origin)){send(res,403,{error:'EHC_ORIGIN_NOT_ALLOWED'});return;}res.writeHead(204);res.end();return;}
   const url=new URL(req.url,'http://localhost');
   if(req.method==='GET'&&url.pathname==='/health'){send(res,200,{status:'ok',protocol:'EHC-BROWSER-EXECUTION-GATEWAY/1.0'});return;}
   if(req.method==='POST'&&url.pathname==='/v1/ehc/execute'){
    if(origin&&!origins.has(origin)){send(res,403,{error:'EHC_ORIGIN_NOT_ALLOWED'});return;}
    const input=await readBody(req,Math.max(maxTextLength*4+16384,32768));
    if(!input||typeof input!=='object'||Array.isArray(input)){send(res,400,{error:'EHC_EXECUTION_INPUT_INVALID'});return;}
    const {plan,proof}=input;
    const planKeys=['protocol','requestId','actorId','deviceId','recipientId','purpose','text','language','voiceURI','scopes','rate','pitch','volume'];
    if(!plan||typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).some(k=>!planKeys.includes(k))||planKeys.some(k=>!(k in plan))||plan.protocol!=='EHC-BROWSER-TTS-PLAN/1.0'||!validString(plan.actorId,160)||!validString(plan.deviceId,160)||
       !validString(plan.recipientId,160)||!validString(plan.requestId,160)||!validString(plan.text,maxTextLength)||!validString(plan.language,64)||
       !validString(plan.purpose,128)||plan.purpose!=='speech-output'||!Array.isArray(plan.scopes)||
       plan.scopes.length!==1||plan.scopes[0]!=='speech'||plan.rate!==1||plan.pitch!==1||plan.volume!==1||
       (plan.voiceURI!==null&&!validString(plan.voiceURI,512))){send(res,400,{error:'EHC_TTS_PLAN_INVALID'});return;}
    const planDigest=digest(plan);
    if(!proof||proof.action!=='grant_own_consent'||proof.planDigest!==planDigest||proof.actorId!==plan.actorId||
       proof.deviceId!==plan.deviceId||proof.recipientId!==plan.recipientId||proof.purpose!==plan.purpose||
       !Array.isArray(proof.scopes)||proof.scopes.length!==1||proof.scopes[0]!=='speech'){
      send(res,403,{error:'EHC_HUMAN_ACTION_PLAN_BINDING_MISMATCH'});return;
    }
    const resource='ehc-plan:'+planDigest,permitExpiresAt=new Date(clock()+permitTtlMs).toISOString();
    const consent=await consentAuthority.grant({humanActionProof:proof,subjectId:plan.actorId,subjectDeviceId:plan.deviceId,
      recipientId:plan.recipientId,purpose:plan.purpose,resource,planDigest,scopes:plan.scopes,expiresAt:null});
    const query={subjectId:plan.actorId,recipientId:plan.recipientId,purpose:plan.purpose,resource,scopes:plan.scopes};
    const authorization=await consentAuthority.authorizeAndRun(query,async evidence=>{
      const executionId='ehc-exec:'+randomUUID(),permit=randomBytes(32).toString('base64url'),issuedAt=new Date(clock()).toISOString();
      await append(journalPath,{type:'browser_tts_authorized',executionId,permitHash:createHash('sha256').update(permit).digest('hex'),
        planDigest,actorId:plan.actorId,deviceId:plan.deviceId,recipientId:plan.recipientId,purpose:plan.purpose,
        consentIds:evidence.consentIds,consentVersions:evidence.versions,issuedAt,expiresAt:permitExpiresAt});
      return {executionId,permit,planDigest,issuedAt,expiresAt:permitExpiresAt,consentEvidence:evidence.records};
    });
    send(res,200,{protocol:'EHC-BROWSER-TTS-AUTHORIZATION/1.0',status:'AUTHORIZED',authorization,
      consent:{consentId:consent.consentId,version:consent.version,decision:consent.decision},
      assurance:{humanPresence:'NOT_ATTESTED',ttsExecution:'CLIENT_REPORTED_ONLY'}});
    return;
   }
   if(req.method==='POST'&&url.pathname==='/v1/ehc/receipt'){
    if(origin&&!origins.has(origin)){send(res,403,{error:'EHC_ORIGIN_NOT_ALLOWED'});return;}
    const input=await readBody(req,8192);
    if(!input||typeof input!=='object'||Array.isArray(input)||!validString(input.executionId,200)||!validString(input.permit,256)||!['started','completed','cancelled','error'].includes(input.event)){
      send(res,400,{error:'EHC_TTS_RECEIPT_INVALID'});return;
    }
    const result=await withLock(journalPath,async()=>{
      const journal=await readJournal(journalPath),permitHash=createHash('sha256').update(input.permit).digest('hex');
      const issued=journal.events.find(e=>e.type==='browser_tts_authorized'&&e.executionId===input.executionId&&e.permitHash===permitHash);
      if(!issued||Date.parse(issued.expiresAt)<=clock())return {status:'REJECTED'};
      const previous=journal.events.filter(e=>e.executionId===input.executionId&&e.type==='browser_tts_client_report');
      if(previous.some(e=>e.event===input.event))return {status:'DUPLICATE',executionId:input.executionId};
      if(input.event==='started'&&previous.length!==0)return {status:'REJECTED'};
      if(input.event!=='started'&&!previous.some(e=>e.event==='started'))return {status:'REJECTED'};
      if(previous.some(e=>['completed','cancelled','error'].includes(e.event)))return {status:'REJECTED'};
      const event={type:'browser_tts_client_report',executionId:input.executionId,event:input.event,
        clientReportedAt:new Date(clock()).toISOString(),detail:validString(input.detail,512)?input.detail:undefined,
        evidenceClass:'UNTRUSTED_CLIENT_TELEMETRY',previousHash:journal.events.at(-1)?.hash||'0'.repeat(64)};
      event.hash=createHash('sha256').update(canonical(event)).digest('hex');journal.events.push(event);
      const tmp=journalPath+'.tmp-'+randomUUID(),h=await open(tmp,'wx',0o600);try{await h.writeFile(JSON.stringify(journal));await h.sync();}finally{await h.close();}await rename(tmp,journalPath);
      return {status:'RECORDED',executionId:input.executionId,evidenceClass:event.evidenceClass,eventHash:event.hash};
    });
    send(res,result.status==='REJECTED'?409:200,result);return;
   }
   send(res,404,{error:'NOT_FOUND'});
  }catch(e){const denied=new Set(['EHC_ACTION_INVALID','EHC_ACTION_DEVICE_MISMATCH','CONSENT_RESOURCE_PLAN_BINDING_MISMATCH','EHC_CONSENT_REQUIRED']);send(res,e.status||(denied.has(e.message)?403:500),{error:e.message||'INTERNAL_ERROR'});}
 }
 return Object.freeze({handle});
}

export {digest as digestEhcBrowserTtsPlan};
