import {createServer} from 'node:http';
import {createIdentityProvider} from '../../providers/identity-provider.mjs';
import {createConsentAuthority} from '../../providers/consent-authority.mjs';
import {createSignedHttpIdentityCredentialResolver} from '../../providers/signed-http-identity-resolver.mjs';
import {createSignedHttpHumanActionChallengeVerifier} from '../../providers/signed-http-human-action-challenge-verifier.mjs';
import {createEhcBrowserExecutionGateway} from './execution-gateway.mjs';

const required=['EHC_IDENTITY_AUTHORITY_URL','EHC_IDENTITY_ISSUER_KEY_ID','EHC_IDENTITY_ISSUER_PUBLIC_KEY_PEM',
 'EHC_IDENTITY_REPLAY_DIR','EHC_CONSENT_JOURNAL_PATH','EHC_EXECUTION_JOURNAL_PATH'];
for(const name of required)if(!process.env[name])throw new Error(name+' is required');
const identityBase=new URL(process.env.EHC_IDENTITY_AUTHORITY_URL);
if(identityBase.protocol!=='https:')throw new Error('EHC_IDENTITY_AUTHORITY_URL must use HTTPS');
const resolveCredential=createSignedHttpIdentityCredentialResolver({
 endpoint:new URL('/v1/device-credentials/resolve',identityBase).toString(),
 issuerKeyId:process.env.EHC_IDENTITY_ISSUER_KEY_ID,
 issuerPublicKeyPem:process.env.EHC_IDENTITY_ISSUER_PUBLIC_KEY_PEM
});
const verifyChallenge=createSignedHttpHumanActionChallengeVerifier({
 endpoint:new URL('/v1/human-action/challenges/consume',identityBase).toString()
});
const identityProvider=createIdentityProvider({
 resolveCredential,replayDirectory:process.env.EHC_IDENTITY_REPLAY_DIR,
 requireIssuerVerified:true,verifyChallenge,requireChallengeVerified:true
});
const consentAuthority=createConsentAuthority({
 path:process.env.EHC_CONSENT_JOURNAL_PATH,verifyHumanAction:identityProvider.verifyHumanAction
});
const allowedOrigins=(process.env.EHC_EXECUTION_ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean);
if(!allowedOrigins.length)throw new Error('EHC_EXECUTION_ALLOWED_ORIGINS must contain the exact browser origin');
const gateway=createEhcBrowserExecutionGateway({
 identityProvider,consentAuthority,journalPath:process.env.EHC_EXECUTION_JOURNAL_PATH,allowedOrigins
});
const port=Number(process.env.PORT||8081);
const server=createServer((req,res)=>{
 if(req.method==='GET'&&new URL(req.url,'http://localhost').pathname==='/health'){
  res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
  res.end(JSON.stringify({status:'ok',protocol:'EHC-EXECUTION-GATEWAY/1.0',storage:'persistent-journals-required'}));
  return;
 }
 gateway.handle(req,res);
});
server.listen(port,'0.0.0.0',()=>process.stdout.write('EHC browser execution gateway listening on '+port+'\n'));
