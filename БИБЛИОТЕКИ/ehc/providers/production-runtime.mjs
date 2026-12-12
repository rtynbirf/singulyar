import {readFile} from 'node:fs/promises';
import {createAdapterManifestStore} from '../../adapter-os/src/manifest-store.mjs';
import {createCommunicationBridge} from '../../adapter-os/src/communication-bridge.mjs';
import {createAdapterTrustProvider} from './adapter-trust-provider.mjs';
import {createIdentityProvider} from './identity-provider.mjs';
import {createConsentAuthority} from './consent-authority.mjs';

/**
 * Production composition root for EHC-150 security authorities.
 * Key material is loaded from operator-managed paths; identity credentials are
 * resolved by the canonical identity authority supplied by the deployment.
 */
export async function createEhcProductionSecurityRuntime({
  manifestDirectory,trustAnchorsPath,revocationPublicKeyPath,revocationStatePath,
  identityReplayDirectory,identityResolveCredential,identityVerifyHumanActionChallenge,consentJournalPath,
  clock=()=>Date.now()
}={}){
  for(const [name,value] of Object.entries({manifestDirectory,trustAnchorsPath,revocationPublicKeyPath,revocationStatePath,identityReplayDirectory,consentJournalPath}))
    if(typeof value!=='string'||!value)throw new TypeError(name+' is required');
  if(typeof identityResolveCredential!=='function')throw new TypeError('canonical identityResolveCredential is required');
  if(typeof identityVerifyHumanActionChallenge!=='function')throw new TypeError('server-issued identityVerifyHumanActionChallenge is required');
  const [trustAnchors,revocationPublicKey]=await Promise.all([
    readFile(trustAnchorsPath,'utf8').then(JSON.parse),
    readFile(revocationPublicKeyPath,'utf8')
  ]);
  if(!trustAnchors||typeof trustAnchors!=='object'||Array.isArray(trustAnchors)||!Object.keys(trustAnchors).length)
    throw new TypeError('trust anchor file must contain a non-empty key-id → public-key map');
  const manifestStore=createAdapterManifestStore({directory:manifestDirectory});
  const adapterTrustProvider=createAdapterTrustProvider({trustAnchors,revocationPublicKey,revocationStatePath,clock});
  const identityProvider=createIdentityProvider({resolveCredential:identityResolveCredential,replayDirectory:identityReplayDirectory,clock,requireIssuerVerified:true,verifyChallenge:identityVerifyHumanActionChallenge,requireChallengeVerified:true});
  const consentAuthority=createConsentAuthority({path:consentJournalPath,verifyHumanAction:identityProvider.verifyHumanAction,clock});
  return Object.freeze({manifestStore,adapterTrustProvider,identityProvider,consentAuthority});
}

/** Compose the production authorities with the real live Adapter OS registry. */
export async function createEhcProductionCommunicationBridge({registry,...securityOptions}={}){
  if(!registry||typeof registry.get!=='function')throw new TypeError('live AdapterRegistry is required');
  const security=await createEhcProductionSecurityRuntime(securityOptions);
  const communication=createCommunicationBridge({
    registry,adapterTrustProvider:security.adapterTrustProvider,
    adapterManifestStore:security.manifestStore,consentAuthority:security.consentAuthority
  });
  return Object.freeze({...security,communication});
}
