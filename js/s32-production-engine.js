/* СИНГУЛЯР-32 · integrated script / dramaturgy / direction runtime
 * Existing scene extension. No second player, no performers/animals generated.
 * Semantic decisions are authored/traceable; live audio features modulate only motion/light.
 */
(function(w,d){
'use strict';
const profiles={
  VfnGUIhaK2Y:{
    id:'VfnGUIhaK2Y',title:'А что если да',
    script:{
      form:'музыкальная смысловая партитура',notion:'переход от тревожного вопроса к разрешению жить и действовать',
      beats:[
        {at:0.0,key:'threshold',purpose:'вопрос ещё не имеет ответа'},
        {at:7.3,key:'permission',purpose:'появляется возможность'},
        {at:22.36,key:'reframing',purpose:'угроза переосмысляется; запертость перестаёт быть нормой'},
        {at:34.98,key:'breath',purpose:'внутреннее напряжение отпускает'},
        {at:55.42,key:'affirmation',purpose:'припев утверждает возможность выбора'},
        {at:63.7,key:'spring',purpose:'контраст войны и начала новой жизни'},
        {at:73.44,key:'flight',purpose:'расширение горизонта и свободы'}
      ]
    },
    dramaturgy:{
      thesis:'не отрицание пережитой угрозы, а постепенное возвращение способности видеть возможность',
      movement:['настороженность','проверка привычных страхов','смена перспективы','выдох','утверждение','расширение'],
      tension:[{at:0,v:.82},{at:22.36,v:.9},{at:34.98,v:.55},{at:55.42,v:.42},{at:73.44,v:.22}],
      rule:'смысл рождается из целого текста и музыкального движения; отдельные слова не превращаются в буквальные предметы'
    },
    direction:{
      skin:'threshold-of-possibility',
      palette:['полуночный сине-зелёный','старое золото','тёплый янтарь','молочное стекло','приглушённый гранат'],
      architecture:'концептуальная сценическая среда «Порог возможностей»: глубокое перспективное пространство, концентрические порталы, стеклянные пространственные рёбра, световые орбиты, парящие фрагменты и раскрывающийся горизонт; никакого бытового интерьера и мебели',
      world:{
        space:'от сжатого сумрачного порога к открытому многослойному горизонту',
        spatialLayers:['передний план — тонкие световые траектории','средний план — система порталов и стеклянных рёбер','дальний план — раскрывающийся горизонт и атмосферная глубина'],
        symbolicMotifs:['порог','орбита','рост','расширение','свет'],
        transformation:'пространство раскрывается вместе с драматургическим движением песни'
      },
      objects:[
        ['portal','концентрические световые порталы','порог и переход между состояниями'],
        ['ribs','веерные стеклянные пространственные рёбра','рост, масштаб и глубина'],
        ['orbit','пересекающиеся световые орбиты','личная траектория и свобода выбора'],
        ['horizon','многослойный раскрывающийся горизонт','расширение возможного'],
        ['crystals','парящие фрагменты молочного стекла','смена перспективы и преломление света'],
        ['beams','объёмные направленные световые потоки','свет как драматургическое действие'],
        ['botanical','абстрактная световая ветвь','органический рост без буквальной иллюстрации'],
        ['mist','тонкие слои атмосферной дымки','воздух, глубина и переход']
      ],
      cues:[
        {at:0,key:'threshold',light:.18,open:.08,scale:.94},
        {at:7.3,key:'permission',light:.28,open:.2,scale:.96},
        {at:22.36,key:'reframing',light:.38,open:.36,scale:.98},
        {at:34.98,key:'breath',light:.58,open:.58,scale:1},
        {at:55.42,key:'affirmation',light:.72,open:.76,scale:1.02},
        {at:63.7,key:'spring',light:.86,open:.88,scale:1.035},
        {at:73.44,key:'flight',light:1,open:1,scale:1.05}
      ]
    },
    provenance: {
      status: 'PARTIAL',
      author: 'UNKNOWN',
      createdAt: 'UNKNOWN',
      sourceRefs: ["repo-path:СИНГУЛЯР_32_СЦЕНА.html#songId=VfnGUIhaK2Y","repo-path:js/s32-production-engine.js#profile=VfnGUIhaK2Y","contract:docs/S32_WORLD_PRODUCTION_CONTRACT.md#4"],
      note: 'Existing profile is present in the repository; its original author and creation timestamp are not recorded in the current source.'
    },
    identity: {
      unitId: 's32-world:VfnGUIhaK2Y',
      version: '1.0.0',
      status: 'PROVISIONAL',
      essentialPaths: [
        'script.notion','script.beats.*.at','script.beats.*.key','script.beats.*.purpose',
        'dramaturgy.thesis','dramaturgy.movement','dramaturgy.tension',
        'direction.world.space','direction.world.transformation','direction.world.spatialLayers',
        'direction.world.symbolicMotifs','direction.cues.*.at','direction.cues.*.key'
      ],
      mutablePaths: [
        'direction.palette','direction.architecture','direction.objects',
        'direction.cues.*.light','direction.cues.*.open','direction.cues.*.scale'
      ],
      boundary: {
        owns: ['script','dramaturgy','direction.world','direction.cues'],
        excludes: ['audio-playback','karaoke-lyrics-sync','song-catalog','external-player-controls'],
        interfaces: ['songId','time','energy']
      },
      evidenceRefs: ["repo-path:СИНГУЛЯР_32_СЦЕНА.html#songId=VfnGUIhaK2Y","repo-path:js/s32-production-engine.js#profile=VfnGUIhaK2Y","contract:docs/S32_WORLD_PRODUCTION_CONTRACT.md#4"]
    }
  }
};
const css=`
.s32-house{position:absolute;inset:0;z-index:3;pointer-events:none;overflow:hidden}.s32-decor{position:absolute;inset:0;z-index:3;pointer-events:none;overflow:hidden;opacity:0;transition:opacity 1.2s}
.canvas[data-s32-skin]:not([data-s32-skin=""]) .s32-decor{opacity:1}
.s32-decor .orn{position:absolute;box-sizing:border-box;transition:filter 1s,opacity 1s,transform 1.2s}
.s32-decor .portal{left:29%;right:29%;top:9%;height:72%;border:2px solid rgba(232,205,151,.62);border-bottom:0;border-radius:50% 50% 4% 4%/48% 48% 0 0;box-shadow:0 0 34px rgba(232,205,151,.18),inset 0 0 28px rgba(164,210,198,.08)}
.s32-decor .portal:before,.s32-decor .portal:after{content:"";position:absolute;inset:5% 7% 0;border:1px solid rgba(164,210,198,.42);border-bottom:0;border-radius:inherit}
.s32-decor .portal:after{inset:13% 17% 0;border-color:rgba(232,205,151,.32)}
.s32-decor .rib{top:12%;height:67%;width:2px;background:linear-gradient(transparent,rgba(165,211,198,.65),rgba(232,205,151,.55),transparent);transform-origin:top;box-shadow:0 0 14px rgba(165,211,198,.2)}
.s32-decor .rib.left{left:27%;transform:rotate(-19deg)}.s32-decor .rib.right{right:27%;transform:rotate(19deg)}
.s32-decor .orbit{left:12%;right:12%;top:22%;height:48%;border:1px solid rgba(232,205,151,.42);border-radius:50%;transform:rotate(-13deg);box-shadow:0 0 22px rgba(165,211,198,.12)}
.s32-decor .horizon{left:0;right:0;bottom:12%;height:36%;background:linear-gradient(180deg,rgba(165,211,198,.02),rgba(165,211,198,.18) 48%,rgba(15,27,39,.08));clip-path:polygon(0 42%,18% 25%,34% 39%,50% 10%,66% 38%,82% 22%,100% 44%,100% 100%,0 100%)}
.s32-decor .crystal{width:7%;height:15%;background:linear-gradient(135deg,rgba(255,244,211,.78),rgba(126,176,168,.22) 55%,rgba(215,176,119,.48));clip-path:polygon(50% 0,100% 38%,72% 100%,22% 82%,0 30%);filter:drop-shadow(0 0 15px rgba(255,230,180,.4))}
.s32-decor .crystal.c1{left:19%;top:38%}.s32-decor .crystal.c2{right:18%;top:47%;transform:scale(.72) rotate(22deg)}.s32-decor .crystal.c3{left:43%;top:18%;transform:scale(.48) rotate(-17deg)}
.s32-decor .beam{top:12%;height:78%;width:9%;background:linear-gradient(180deg,rgba(255,231,184,.14),rgba(165,211,198,.03),transparent);clip-path:polygon(43% 0,57% 0,100% 100%,0 100%);filter:blur(8px)}
.s32-decor .beam.left{left:34%;transform:rotate(9deg)}.s32-decor .beam.right{right:34%;transform:rotate(-9deg)}
.s32-decor .branch{left:43%;right:43%;bottom:17%;height:38%;opacity:.68}
.s32-decor .branch:before,.s32-decor .branch:after{content:"";position:absolute;bottom:0;left:50%;width:2px;height:100%;background:linear-gradient(#e4c78e,#6e9a8f);transform:rotate(22deg);transform-origin:bottom;box-shadow:12px -45px 0 -1px #b7c8a2,-13px -78px 0 -1px #b7c8a2}
.s32-decor .branch:after{transform:rotate(-25deg);height:83%}
.s32-decor .mist{left:0;right:0;bottom:8%;height:44%;background:radial-gradient(ellipse at 50% 70%,rgba(172,208,194,.16),transparent 68%);filter:blur(18px)}
.s32-decor[data-phase="threshold"]{--reveal:.12}
.s32-decor[data-phase="permission"]{--reveal:.24}
.s32-decor[data-phase="reframing"]{--reveal:.42}
.s32-decor[data-phase="breath"]{--reveal:.62}
.s32-decor[data-phase="affirmation"]{--reveal:.78}
.s32-decor[data-phase="spring"]{--reveal:.9}
.s32-decor[data-phase="flight"]{--reveal:1}
.s32-decor .orn{filter:brightness(calc(.55 + var(--reveal,.12)*.55));}
.s32-decor .portal{opacity:calc(.35 + var(--reveal,.12)*.65)}
.s32-decor .orbit{opacity:calc(.25 + var(--reveal,.12)*.75)}
.s32-decor .horizon{opacity:calc(.2 + var(--reveal,.12)*.8)}
.s32-decor .crystal{opacity:calc(.2 + var(--reveal,.12)*.8)}
.s32-decor .beam{opacity:calc(.15 + var(--reveal,.12)*.85)}
.s32-decor .branch{transform:scale(calc(.86 + var(--reveal,.12)*.14));transform-origin:bottom}
.s32-skin-control{margin-top:12px;padding:10px 11px;border:1px solid rgba(220,178,105,.28);border-radius:10px;background:linear-gradient(135deg,rgba(18,25,34,.82),rgba(67,39,48,.58));}
.s32-skin-control label{display:block;margin-bottom:6px;color:#d9bd8b;font-size:11px;letter-spacing:.08em;text-transform:uppercase}
.s32-skin-control select{width:100%;padding:8px 9px;border:1px solid rgba(220,178,105,.38);border-radius:7px;background:#171c25;color:#f4e7cc;font:inherit;font-size:12px}
@media(prefers-reduced-motion:reduce){.s32-decor,.s32-decor .orn{transition:none!important}}
`;
// Registry is the stable contract between song interpretation and stage skins.
const skinRegistry=Object.create(null);
const manualSelections=Object.create(null);

function getPathValue(root,path){
 const segments=String(path).split('.');let values=[root];
 for(const segment of segments){
  if(segment==='*')values=values.reduce((out,value)=>out.concat(Array.isArray(value)?value:[]),[]);
  else values=values.map(value=>value&&Object.prototype.hasOwnProperty.call(value,segment)?value[segment]:undefined);
 }
 return segments.includes('*')?values:(values.length===1?values[0]:values);
}
function canonicalValue(value){
 if(Array.isArray(value))return value.map(canonicalValue);
 if(value&&typeof value==='object'){const out={};Object.keys(value).sort().forEach(key=>{out[key]=canonicalValue(value[key]);});return out;}
 return value;
}
function sameValue(a,b){return JSON.stringify(canonicalValue(a))===JSON.stringify(canonicalValue(b));}
function validStringList(value){return Array.isArray(value)&&value.length>0&&value.every(item=>typeof item==='string'&&item.trim())&&new Set(value).size===value.length;}
function hasPathValue(value){return value!==undefined&&value!==null&&(!Array.isArray(value)||(value.length>0&&value.every(item=>item!==undefined&&item!==null)));}
function validateWorldIdentity(profile){
 const identity=profile&&profile.identity,provenance=profile&&profile.provenance;
 if(!identity||typeof identity!=='object')return {status:'UNKNOWN',reason:'missing-world-identity'};
 if(typeof identity.unitId!=='string'||!identity.unitId.trim()||typeof identity.version!=='string'||!identity.version.trim())return {status:'UNKNOWN',reason:'missing-identity-unit-or-version'};
 if(!['PROVISIONAL','APPROVED'].includes(identity.status))return {status:'UNKNOWN',reason:'invalid-identity-status'};
 if(identity.status==='APPROVED'&&(typeof identity.approvalRef!=='string'||!identity.approvalRef.trim()))return {status:'UNKNOWN',reason:'approved-identity-missing-approval-reference'};
 if(!validStringList(identity.essentialPaths)||!validStringList(identity.mutablePaths))return {status:'UNKNOWN',reason:'incomplete-identity-paths'};
 if(!identity.boundary||!validStringList(identity.boundary.owns)||!validStringList(identity.boundary.excludes)||!validStringList(identity.boundary.interfaces))return {status:'UNKNOWN',reason:'incomplete-identity-boundary'};
 if(!validStringList(identity.evidenceRefs))return {status:'UNKNOWN',reason:'missing-identity-evidence'};
 if(!provenance||!['PARTIAL','VERIFIED'].includes(provenance.status))return {status:'UNKNOWN',reason:'missing-profile-provenance'};
 if(typeof provenance.author!=='string'||!provenance.author.trim()||typeof provenance.createdAt!=='string'||!provenance.createdAt.trim())return {status:'UNKNOWN',reason:'incomplete-provenance-fields'};
 if(provenance.status==='VERIFIED'&&(provenance.author==='UNKNOWN'||provenance.createdAt==='UNKNOWN'||typeof provenance.verifiedBy!=='string'||!provenance.verifiedBy.trim()||typeof provenance.verificationRef!=='string'||!provenance.verificationRef.trim()))return {status:'UNKNOWN',reason:'verified-provenance-missing-attestation'};
 if(!validStringList(provenance.sourceRefs)||!sameValue(provenance.sourceRefs,identity.evidenceRefs))return {status:'UNKNOWN',reason:'provenance-evidence-reference-mismatch'};
 if(identity.status==='APPROVED'&&provenance.status!=='VERIFIED')return {status:'UNKNOWN',reason:'approval-requires-verified-provenance'};
 const unresolved=identity.essentialPaths.concat(identity.mutablePaths).filter(path=>!hasPathValue(getPathValue(profile,path)));
 if(unresolved.length)return {status:'UNKNOWN',reason:'unresolved-identity-paths',unresolved};
 return {status:'PASS',reason:'identity-contract-complete',unitId:identity.unitId,provenanceStatus:provenance.status};
}
function assessParentArtifactFreshness(profile,currentParentArtifacts){
 const expected=profile&&profile.provenance&&profile.provenance.parentArtifacts;
 if(!Array.isArray(expected)||!expected.length)return {status:'UNKNOWN',reason:'parent-artifact-lineage-missing',reviewRequired:true};
 if(!Array.isArray(currentParentArtifacts))return {status:'UNKNOWN',reason:'current-parent-artifacts-unavailable',reviewRequired:true};
 const valid=row=>row&&typeof row.artifactId==='string'&&row.artifactId.trim()&&typeof row.version==='string'&&row.version.trim()&&typeof row.ref==='string'&&row.ref.trim();
 if(!expected.every(valid)||!currentParentArtifacts.every(valid))return {status:'UNKNOWN',reason:'incomplete-parent-artifact-reference',reviewRequired:true};
 const ids=expected.map(row=>row.artifactId);
 if(new Set(ids).size!==ids.length||new Set(currentParentArtifacts.map(row=>row.artifactId)).size!==currentParentArtifacts.length)return {status:'UNKNOWN',reason:'duplicate-parent-artifact-id',reviewRequired:true};
 const currentById=new Map(currentParentArtifacts.map(row=>[row.artifactId,row]));
 const stale=[],missing=[];
 expected.forEach(row=>{
  const current=currentById.get(row.artifactId);
  if(!current)missing.push(row.artifactId);
  else if(current.version!==row.version||current.ref!==row.ref)stale.push({artifactId:row.artifactId,expectedVersion:row.version,currentVersion:current.version,expectedRef:row.ref,currentRef:current.ref});
 });
 if(missing.length)return {status:'UNKNOWN',reason:'parent-artifact-not-found',missing,reviewRequired:true};
 if(stale.length)return {status:'STALE',reason:'parent-artifact-version-changed',stale,reviewRequired:true};
 return {status:'CURRENT',reason:'parent-artifact-lineage-matches',checked:expected.length,reviewRequired:false};
}
function assessProductionGateReadiness(profile,gateId,currentParentArtifacts,requiredParentArtifactIds){
 const gate=String(gateId||'').trim();
 if(!/^W(?:0[2-9]|1[0-2])$/.test(gate))return {status:'UNKNOWN',reason:'unsupported-production-gate',gateId:gate,reviewRequired:true};
 if(!Array.isArray(requiredParentArtifactIds)||!requiredParentArtifactIds.length||requiredParentArtifactIds.some(id=>typeof id!=='string'||!id.trim())||new Set(requiredParentArtifactIds).size!==requiredParentArtifactIds.length)return {status:'UNKNOWN',reason:'invalid-gate-dependencies',gateId:gate,reviewRequired:true};
 const parents=profile&&profile.provenance&&profile.provenance.parentArtifacts;
 if(!Array.isArray(parents))return {status:'UNKNOWN',reason:'parent-artifact-lineage-missing',gateId:gate,reviewRequired:true};
 const required=new Set(requiredParentArtifactIds);
 const expected=parents.filter(row=>row&&required.has(row.artifactId));
 if(expected.length!==required.size)return {status:'HOLD',reason:'required-parent-not-recorded',gateId:gate,missing:requiredParentArtifactIds.filter(id=>!expected.some(row=>row&&row.artifactId===id)),reviewRequired:true};
 const current=Array.isArray(currentParentArtifacts)?currentParentArtifacts.filter(row=>row&&required.has(row.artifactId)):currentParentArtifacts;
 const freshness=assessParentArtifactFreshness({provenance:{parentArtifacts:expected}},current);
 if(freshness.status==='CURRENT')return {status:'READY',reason:'required-parent-artifacts-current',gateId:gate,checked:freshness.checked,reviewRequired:false};
 if(freshness.status==='STALE')return {status:'BLOCKED',reason:'required-parent-artifact-changed',gateId:gate,stale:freshness.stale,reviewRequired:true};
 return {status:'HOLD',reason:freshness.reason,gateId:gate,missing:freshness.missing,reviewRequired:true};
}
function detectUndeclaredDependencySignals(declaredArtifactIds,observedChangedArtifactIds){
 const validList=value=>Array.isArray(value)&&value.every(id=>typeof id==='string'&&id.trim())&&new Set(value).size===value.length;
 if(!validList(declaredArtifactIds)||!validList(observedChangedArtifactIds))return {status:'UNKNOWN',reason:'invalid-dependency-observation',reviewRequired:true};
 const declared=new Set(declaredArtifactIds),observed=observedChangedArtifactIds.slice();
 const undeclared=observed.filter(id=>!declared.has(id));
 if(undeclared.length)return {status:'UNDECLARED_DEPENDENCY_SIGNAL',reason:'observed-change-outside-declared-dependencies',undeclaredArtifactIds:undeclared,observedArtifactIds:observed,declaredArtifactIds:declaredArtifactIds.slice(),reviewRequired:true,assurance:'OBSERVATION_SIGNAL_ONLY'};
 return {status:'NO_SIGNAL_IN_OBSERVED_CHANGES',reason:'no-observed-undeclared-change',observedArtifactIds:observed,declaredArtifactIds:declaredArtifactIds.slice(),reviewRequired:false,assurance:'OBSERVATION_SIGNAL_ONLY'};
}
function compareWorldProfileContinuity(previousProfile,nextProfile){
 const previousCheck=validateWorldIdentity(previousProfile),nextCheck=validateWorldIdentity(nextProfile);
 if(previousCheck.status!=='PASS'||nextCheck.status!=='PASS')return {status:'UNKNOWN',reason:'incomplete-world-identity',previousReason:previousCheck.reason,nextReason:nextCheck.reason,reviewRequired:true};
 const previous=previousProfile.identity,next=nextProfile.identity;
 if(previous.unitId!==next.unitId)return {status:'PARTIAL',reason:'different-unit',previousUnitId:previous.unitId,nextUnitId:next.unitId,reviewRequired:true};
 const approved=previous.status==='APPROVED',protectedStatus=approved?'FAIL':'PARTIAL';
 if(!sameValue(previous.essentialPaths,next.essentialPaths))return {status:protectedStatus,reason:'essential-path-set-changed',reviewRequired:true};
 if(!sameValue(previous.mutablePaths,next.mutablePaths))return {status:'PARTIAL',reason:'mutable-path-contract-changed',reviewRequired:true};
 if(!sameValue(previous.boundary,next.boundary))return {status:protectedStatus,reason:'boundary-changed',reviewRequired:true};
 if(!sameValue(previous.evidenceRefs,next.evidenceRefs))return {status:'PARTIAL',reason:'evidence-lineage-changed',reviewRequired:true};
 const previousParents=previousProfile.provenance&&previousProfile.provenance.parentArtifacts;
 const nextParents=nextProfile.provenance&&nextProfile.provenance.parentArtifacts;
 if((previousParents!==undefined||nextParents!==undefined)&&(!Array.isArray(previousParents)||!Array.isArray(nextParents)||!sameValue(previousParents,nextParents)))return {status:'PARTIAL',reason:'parent-artifact-lineage-changed',reviewRequired:true};
 if(approved&&next.status!=='APPROVED')return {status:'PARTIAL',reason:'approval-downgraded',reviewRequired:true};
 if(approved&&next.approvalRef!==previous.approvalRef)return {status:'PARTIAL',reason:'approval-reference-changed',reviewRequired:true};
 const changedEssentialPaths=previous.essentialPaths.filter(path=>!sameValue(getPathValue(previousProfile,path),getPathValue(nextProfile,path)));
 if(changedEssentialPaths.length)return {status:protectedStatus,reason:'essential-properties-changed',changedEssentialPaths,reviewRequired:true};
 const changedMutablePaths=previous.mutablePaths.filter(path=>!sameValue(getPathValue(previousProfile,path),getPathValue(nextProfile,path)));
 return {status:'PASS',reason:'essential-properties-and-boundary-unchanged',unitId:previous.unitId,identityStatus:next.status,provenanceStatus:nextProfile.provenance.status,changedMutablePaths,assurance:'STRUCTURAL_CONTRACT_ONLY',reviewRequired:false};
}

function assessEvidenceRecordIntegrity(requiredRecords,suppliedRecords){
 const unknown=reason=>({status:'UNKNOWN',reason,reviewRequired:true,assurance:'CONTENT_CONSISTENCY_ONLY'});
 const contradicted=reason=>({status:'CONTRADICTED',reason,reviewRequired:true,assurance:'CONTENT_CONSISTENCY_ONLY'});
 const validRequired=row=>row&&typeof row.ref==='string'&&row.ref.trim()&&typeof row.kind==='string'&&row.kind.trim()&&row.claims&&typeof row.claims==='object'&&!Array.isArray(row.claims);
 const validSupplied=row=>row&&typeof row.ref==='string'&&row.ref.trim()&&typeof row.kind==='string'&&row.kind.trim()&&typeof row.content==='string'&&row.content.trim();
 if(!Array.isArray(requiredRecords)||!requiredRecords.length||!requiredRecords.every(validRequired)||!Array.isArray(suppliedRecords)||!suppliedRecords.every(validSupplied))return unknown('invalid-evidence-record-input');
 const requiredRefs=requiredRecords.map(row=>row.ref), suppliedRefs=suppliedRecords.map(row=>row.ref);
 if(new Set(requiredRefs).size!==requiredRefs.length||new Set(suppliedRefs).size!==suppliedRefs.length)return unknown('duplicate-evidence-reference');
 const byRef=new Map(suppliedRecords.map(row=>[row.ref,row]));
 const checked=[];
 for(const requirement of requiredRecords){
  const record=byRef.get(requirement.ref);
  if(!record)return unknown('evidence-record-missing:'+requirement.ref);
  if(record.kind!==requirement.kind)return contradicted('evidence-kind-mismatch:'+requirement.ref);
  let parsed;
  try{parsed=JSON.parse(record.content);}catch(_){return contradicted('evidence-content-not-valid-json:'+requirement.ref);}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return contradicted('evidence-content-not-object:'+requirement.ref);
  if(!sameValue(parsed,requirement.claims))return contradicted('evidence-content-claims-mismatch:'+requirement.ref);
  checked.push({ref:requirement.ref,kind:requirement.kind,contentMatched:true});
 }
 return {status:'CONTENT_MATCHED',reason:'all-required-evidence-content-matches-declared-claims',checked,reviewRequired:true,assurance:'CONTENT_CONSISTENCY_ONLY',limitations:['This check compares supplied document content with declared claims; it does not authenticate the author, storage origin, timestamp, or chain of custody.','A matching document may still contain false claims.','Cryptographic integrity and independent corroboration require a trusted source and verification process.']};
}
function assessEvidenceProvenanceGraph(records){
 const unknown=reason=>({status:'UNKNOWN',reason,reviewRequired:true,assurance:'PROVENANCE_STRUCTURE_ONLY'});
 const contradicted=reason=>({status:'CONTRADICTED',reason,reviewRequired:true,assurance:'PROVENANCE_STRUCTURE_ONLY'});
 const valid=row=>row&&typeof row.ref==='string'&&row.ref.trim()&&typeof row.sourceId==='string'&&row.sourceId.trim()&&typeof row.author==='string'&&row.author.trim()&&row.author!=='UNKNOWN'&&typeof row.createdAt==='string'&&Number.isFinite(Date.parse(row.createdAt))&&Array.isArray(row.parentRefs)&&row.parentRefs.every(ref=>typeof ref==='string'&&ref.trim());
 if(!Array.isArray(records)||!records.length||!records.every(valid))return unknown('incomplete-provenance-metadata');
 const refs=records.map(row=>row.ref);
 if(new Set(refs).size!==refs.length)return unknown('duplicate-provenance-reference');
 const byRef=new Map(records.map(row=>[row.ref,row]));
 for(const row of records)for(const parentRef of row.parentRefs)if(!byRef.has(parentRef))return unknown('unresolved-provenance-parent:'+parentRef);
 const visiting=new Set(),visited=new Set();
 function visit(ref){
  if(visiting.has(ref))return false;
  if(visited.has(ref))return true;
  visiting.add(ref);
  for(const parentRef of byRef.get(ref).parentRefs)if(!visit(parentRef))return false;
  visiting.delete(ref);visited.add(ref);return true;
 }
 for(const ref of refs)if(!visit(ref))return contradicted('cyclic-provenance-chain:'+ref);
 const rootsFor=ref=>{
  const roots=new Set(),seen=new Set();
  function walk(current){
   if(seen.has(current))return;seen.add(current);
   const row=byRef.get(current);
   if(!row.parentRefs.length)roots.add(row.sourceId);
   else row.parentRefs.forEach(walk);
  }
  walk(ref);return roots;
 };
 const rows=records.map(row=>({ref:row.ref,sourceId:row.sourceId,authorDeclared:row.author,createdAtDeclared:row.createdAt,rootSourceIds:Array.from(rootsFor(row.ref)).sort()}));
 const sharedRoot=rows.some((row,i)=>rows.slice(i+1).some(other=>row.rootSourceIds.some(root=>other.rootSourceIds.includes(root))));
 return {status:sharedRoot?'SHARED_PROVENANCE_ROOT':'DISTINCT_DECLARED_ROOTS',reason:sharedRoot?'records-share-at-least-one-declared-origin':'no-shared-origin-declared-in-supplied-graph',records:rows,reviewRequired:true,assurance:'PROVENANCE_STRUCTURE_ONLY',limitations:['Author and timestamp fields are declarations and are not authenticated.','Distinct declared roots do not prove source independence; undeclared common origins may exist.','Acyclic lineage does not prove document truth or chain-of-custody authenticity.']};
}
function assessEvidenceIndependence(records){
 const unknown=reason=>({status:'UNKNOWN',reason,reviewRequired:true,assurance:'DECLARED_INDEPENDENCE_METADATA_ONLY'});
 if(!Array.isArray(records)||records.length<2)return unknown('need-at-least-two-evidence-records');
 const valid=row=>row&&typeof row.ref==='string'&&row.ref.trim()&&typeof row.controllerId==='string'&&row.controllerId.trim()&&row.controllerId!=='UNKNOWN'&&Array.isArray(row.informationRootIds)&&row.informationRootIds.length>0&&row.informationRootIds.every(id=>typeof id==='string'&&id.trim())&&new Set(row.informationRootIds).size===row.informationRootIds.length;
 if(!records.every(valid))return unknown('missing-controller-or-information-lineage-declaration');
 const refs=records.map(row=>row.ref);
 if(new Set(refs).size!==refs.length)return unknown('duplicate-evidence-reference');
 const controllers=new Map(),informationRoots=new Map();
 records.forEach(row=>{
  if(!controllers.has(row.controllerId))controllers.set(row.controllerId,[]);
  controllers.get(row.controllerId).push(row.ref);
  row.informationRootIds.forEach(id=>{if(!informationRoots.has(id))informationRoots.set(id,[]);informationRoots.get(id).push(row.ref);});
 });
 const sharedControllers=Array.from(controllers.entries()).filter(([,refs])=>refs.length>1).map(([id,refs])=>({controllerId:id,refs}));
 const sharedInformationRoots=Array.from(informationRoots.entries()).filter(([,refs])=>refs.length>1).map(([id,refs])=>({informationRootId:id,refs}));
 const dependent=sharedControllers.length>0||sharedInformationRoots.length>0;
 return {status:dependent?'DECLARED_DEPENDENCE_SIGNAL':'NO_DECLARED_OVERLAP',reason:sharedControllers.length&&sharedInformationRoots.length?'shared-declared-controller-and-information-basis':sharedControllers.length?'shared-declared-controller':sharedInformationRoots.length?'shared-declared-information-basis':'no-overlap-declared-in-supplied-records',sharedControllers,sharedInformationRoots,records:records.map(row=>({ref:row.ref,controllerId:row.controllerId,informationRootIds:row.informationRootIds.slice().sort()})),reviewRequired:true,assurance:'DECLARED_INDEPENDENCE_METADATA_ONLY',limitations:['Controller and information-lineage fields are declarations, not authenticated facts.','No declared overlap does not prove independence; undeclared coordination or common inputs may exist.','Shared control or information ancestry is a dependence signal, not proof that the evidence is false.','This assessment does not establish document authenticity, measurement validity, or claim truth.']};
}

function auditEvidenceSetStructure(expectedInventory,suppliedRecords){
 const unknown=reason=>({status:'UNKNOWN',reason,reviewRequired:true,assurance:'DECLARED_EVIDENCE_SET_STRUCTURE_ONLY'});
 const validInventory=row=>row&&typeof row.ref==='string'&&row.ref.trim()&&typeof row.originId==='string'&&row.originId.trim();
 const validRecord=row=>row&&typeof row.ref==='string'&&row.ref.trim()&&typeof row.content==='string'&&Array.isArray(row.controllerChainIds)&&row.controllerChainIds.length>0&&row.controllerChainIds.every(id=>typeof id==='string'&&id.trim())&&new Set(row.controllerChainIds).size===row.controllerChainIds.length&&Array.isArray(row.informationRootIds)&&row.informationRootIds.length>0&&row.informationRootIds.every(id=>typeof id==='string'&&id.trim())&&new Set(row.informationRootIds).size===row.informationRootIds.length;
 if(!Array.isArray(expectedInventory)||!expectedInventory.length||!expectedInventory.every(validInventory)||!Array.isArray(suppliedRecords)||!suppliedRecords.every(validRecord))return unknown('invalid-or-incomplete-evidence-set-input');
 const expectedRefs=expectedInventory.map(row=>row.ref), suppliedRefs=suppliedRecords.map(row=>row.ref);
 if(new Set(expectedRefs).size!==expectedRefs.length||new Set(suppliedRefs).size!==suppliedRefs.length)return unknown('duplicate-evidence-reference');
 const expectedByRef=new Map(expectedInventory.map(row=>[row.ref,row]));
 const suppliedByRef=new Map(suppliedRecords.map(row=>[row.ref,row]));
 const unexpected=suppliedRefs.filter(ref=>!expectedByRef.has(ref));
 if(unexpected.length)return unknown('evidence-not-in-declared-inventory:'+unexpected.join(','));
 const omitted=expectedRefs.filter(ref=>!suppliedByRef.has(ref));
 const originGroups=new Map(),controllerGroups=new Map(),informationGroups=new Map(),contentGroups=new Map();
 const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
 const invalidContent=[];
 suppliedRecords.forEach(record=>{
  const origin=expectedByRef.get(record.ref).originId;
  if(!originGroups.has(origin))originGroups.set(origin,[]);
  originGroups.get(origin).push(record.ref);
  record.controllerChainIds.forEach(id=>{if(!controllerGroups.has(id))controllerGroups.set(id,[]);controllerGroups.get(id).push(record.ref);});
  record.informationRootIds.forEach(id=>{if(!informationGroups.has(id))informationGroups.set(id,[]);informationGroups.get(id).push(record.ref);});
  try{
   const parsed=JSON.parse(record.content);
   if(!parsed||typeof parsed!=='object')throw new Error('not-object');
   const fingerprint=canonical(parsed);
   if(!contentGroups.has(fingerprint))contentGroups.set(fingerprint,[]);
   contentGroups.get(fingerprint).push(record.ref);
  }catch(_){invalidContent.push(record.ref);}
 });
 if(invalidContent.length)return unknown('invalid-evidence-content:'+invalidContent.join(','));
 const splitSources=Array.from(originGroups.entries()).filter(([,refs])=>refs.length>1).map(([originId,refs])=>({originId,refs}));
 const sharedControllers=Array.from(controllerGroups.entries()).filter(([,refs])=>new Set(refs).size>1).map(([controllerId,refs])=>({controllerId,refs:Array.from(new Set(refs))}));
 const sharedInformationRoots=Array.from(informationGroups.entries()).filter(([,refs])=>new Set(refs).size>1).map(([informationRootId,refs])=>({informationRootId,refs:Array.from(new Set(refs))}));
 const duplicateContent=Array.from(contentGroups.entries()).filter(([,refs])=>refs.length>1).map(([fingerprint,refs])=>({fingerprint,refs}));
 const signals=[];
 if(omitted.length)signals.push({type:'OMITTED_DECLARED_EVIDENCE',refs:omitted});
 if(splitSources.length)signals.push({type:'SOURCE_FRAGMENTATION_SIGNAL',groups:splitSources});
 if(sharedControllers.length)signals.push({type:'SHARED_CONTROLLER_CHAIN_SIGNAL',groups:sharedControllers});
 if(sharedInformationRoots.length)signals.push({type:'SHARED_INFORMATION_BASIS_SIGNAL',groups:sharedInformationRoots});
 if(duplicateContent.length)signals.push({type:'DUPLICATE_CONTENT_SIGNAL',groups:duplicateContent});
 return {status:signals.length?'STRUCTURE_MANIPULATION_SIGNAL':'NO_DECLARED_STRUCTURE_SIGNAL',reason:signals.length?'one-or-more-evidence-set-structure-signals-found':'no-signals-in-declared-inventory-and-supplied-records',signals,inventoryCount:expectedInventory.length,suppliedCount:suppliedRecords.length,reviewRequired:true,assurance:'DECLARED_EVIDENCE_SET_STRUCTURE_ONLY',limitations:['The inventory is supplied by the caller; this function cannot prove that the inventory itself is complete or unbiased.','Origin and controller-chain identifiers are declarations and are not authenticated.','Canonical JSON equality detects exact structured-content duplication despite key order/whitespace, not paraphrase, semantic copying, or transformed information.','A detected signal requires review and does not by itself prove manipulation, collusion, or false evidence.','A clean result does not establish independence, completeness, authenticity, or truth.']};
}

function auditEvidenceIntakeCoverage(scope,intakeLedger,expectedInventory,suppliedRecords){
 const unknown=reason=>({status:'UNKNOWN',reason,reviewRequired:true,assurance:'UNAUTHENTICATED_INTAKE_DECLARATION'});
 const textValue=value=>typeof value==='string'&&value.trim().length>0;
 if(!scope||!textValue(scope.scopeId)||!textValue(scope.authorityRef)||!textValue(scope.snapshotRef)||!textValue(scope.cutoff))return unknown('missing-audit-scope-or-external-authority-reference');
 const cutoff=Date.parse(scope.cutoff);
 if(!Number.isFinite(cutoff)||!Number.isInteger(scope.sequenceStart)||!Number.isInteger(scope.sequenceEnd)||scope.sequenceStart<0||scope.sequenceEnd<scope.sequenceStart)return unknown('invalid-cutoff-or-sequence-boundary');
 if(!Array.isArray(intakeLedger)||!intakeLedger.length||!Array.isArray(expectedInventory)||!expectedInventory.length||!Array.isArray(suppliedRecords))return unknown('missing-ledger-inventory-or-supplied-set');
 const validReceipt=row=>row&&textValue(row.receiptId)&&Number.isInteger(row.sequence)&&textValue(row.evidenceRef)&&textValue(row.receivedAt)&&textValue(row.sourceRef)&&row.scopeId===scope.scopeId&&row.snapshotRef===scope.snapshotRef;
 const validInventory=row=>row&&textValue(row.ref)&&textValue(row.intakeReceiptId);
 const validSupplied=row=>row&&textValue(row.ref);
 if(!intakeLedger.every(validReceipt)||!expectedInventory.every(validInventory)||!suppliedRecords.every(validSupplied))return unknown('invalid-intake-ledger-or-inventory-record');
 const sequences=intakeLedger.map(row=>row.sequence).sort((a,b)=>a-b);
 const expectedCount=scope.sequenceEnd-scope.sequenceStart+1;
 if(intakeLedger.length!==expectedCount||sequences.some((value,index)=>value!==scope.sequenceStart+index))return unknown('intake-sequence-gap-or-boundary-mismatch');
 const unique=values=>new Set(values).size===values.length;
 if(!unique(intakeLedger.map(row=>row.receiptId))||!unique(intakeLedger.map(row=>row.sequence))||!unique(intakeLedger.map(row=>row.evidenceRef))||!unique(expectedInventory.map(row=>row.ref))||!unique(expectedInventory.map(row=>row.intakeReceiptId))||!unique(suppliedRecords.map(row=>row.ref)))return unknown('duplicate-receipt-sequence-or-evidence-reference');
 if(suppliedRecords.some(row=>!expectedInventory.some(item=>item.ref===row.ref)))return unknown('supplied-evidence-outside-inventory');
 const invalidTime=intakeLedger.some(row=>{const time=Date.parse(row.receivedAt);return !Number.isFinite(time)||time>cutoff;});
 if(invalidTime)return unknown('receipt-time-invalid-or-after-audit-cutoff');
 const receiptById=new Map(intakeLedger.map(row=>[row.receiptId,row]));
 const inventoryByReceipt=new Map(expectedInventory.map(row=>[row.intakeReceiptId,row]));
 const inventoryByRef=new Map(expectedInventory.map(row=>[row.ref,row]));
 const signals=[];
 const ledgerNotInventoried=intakeLedger.filter(row=>!inventoryByReceipt.has(row.receiptId)||inventoryByReceipt.get(row.receiptId).ref!==row.evidenceRef);
 const inventoryWithoutReceipt=expectedInventory.filter(row=>!receiptById.has(row.intakeReceiptId)||receiptById.get(row.intakeReceiptId).evidenceRef!==row.ref);
 const suppliedRefs=new Set(suppliedRecords.map(row=>row.ref));
 const omittedFromSupplied=expectedInventory.filter(row=>!suppliedRefs.has(row.ref)).map(row=>row.ref);
 if(ledgerNotInventoried.length)signals.push({type:'INTAKE_RECEIPT_OMITTED_FROM_INVENTORY',receiptIds:ledgerNotInventoried.map(row=>row.receiptId),evidenceRefs:ledgerNotInventoried.map(row=>row.evidenceRef)});
 if(inventoryWithoutReceipt.length)signals.push({type:'INVENTORY_ITEM_WITHOUT_MATCHING_RECEIPT',refs:inventoryWithoutReceipt.map(row=>row.ref)});
 if(omittedFromSupplied.length)signals.push({type:'RECEIVED_EVIDENCE_OMITTED_FROM_AUDIT_SET',refs:omittedFromSupplied});
 return {status:signals.length?'INTAKE_COVERAGE_SIGNAL':'DECLARED_INTAKE_COVERAGE_MATCHED',reason:signals.length?'intake-ledger-inventory-or-audit-set-mismatch':'declared-sequence-and-evidence-coverage-match',scopeId:scope.scopeId,sequenceStart:scope.sequenceStart,sequenceEnd:scope.sequenceEnd,receiptCount:intakeLedger.length,inventoryCount:expectedInventory.length,suppliedCount:suppliedRecords.length,signals,reviewRequired:true,assurance:'UNAUTHENTICATED_INTAKE_DECLARATION',limitations:['Authority and snapshot references are declarations; this function does not authenticate signatures, trusted timestamps, append-only storage, or the authority itself.','A matching ledger proves only consistency within the supplied scope and sequence boundary; it cannot reveal evidence never registered by the declared authority.','The audit cutoff and scope must be established independently of the party whose evidence is being assessed.','A clean result does not establish evidence authenticity, independence, completeness beyond the declared intake boundary, or truth.']};
}


/*
 * Сквозная граница доверия для S32 Intake.
 * Не реализует второй паспорт/журнал/реестр полномочий: вызывает адаптеры
 * существующих node-passport, OHCA и EIR. Без любого звена — только UNKNOWN.
 */
async function assessEvidenceIntakeTrust(scope,intakeLedger,expectedInventory,suppliedRecords,adapters){
 let coverage=null;
 const unknown=(reason,details)=>({
  status:'UNKNOWN',reason,coverageStatus:coverage?coverage.status:'UNKNOWN',reviewRequired:true,
  assurance:'UNAUTHENTICATED_INTAKE_DECLARATION',details:details||null,
  limitations:[
   'This gate does not implement a trust store, authority registry, ledger, or cryptographic primitive.',
   'Adapters must call the existing node-passport, OHCA authority verifier, and EIR ledger/checkpoint verifier.',
   'A VERIFIED adapter response is meaningful only when the adapter is bound to an independently governed trust root.'
  ]
 });
 const cutoff=scope&&typeof scope.cutoff==='string'?Date.parse(scope.cutoff):NaN;
 if(!Number.isFinite(cutoff))return unknown('invalid-audit-cutoff');
 coverage=auditEvidenceIntakeCoverage(scope,intakeLedger,expectedInventory,suppliedRecords);
 if(coverage.status!=='DECLARED_INTAKE_COVERAGE_MATCHED')return unknown('declared-intake-coverage-not-clean',coverage.signals||[]);
 if(!adapters||typeof adapters.verifyPassport!=='function'||typeof adapters.verifyAuthority!=='function'||typeof adapters.verifyLedgerCheckpoint!=='function'){
  return unknown('required-existing-trust-adapter-unavailable');
 }
 try{
  const passport=await adapters.verifyPassport(scope,intakeLedger,expectedInventory);
  if(!passport||passport.status!=='VERIFIED')return unknown('node-passport-verification-not-verified',passport&&passport.reason);
  const authority=await adapters.verifyAuthority(scope,passport);
  if(!authority||authority.status!=='VERIFIED')return unknown('ohca-authority-verification-not-verified',authority&&authority.reason);
  const ledger=await adapters.verifyLedgerCheckpoint(scope,intakeLedger,expectedInventory);
  if(!ledger||ledger.status!=='VERIFIED')return unknown('eir-checkpoint-verification-not-verified',ledger&&ledger.reason);
  const requiredText=value=>typeof value==='string'&&value.trim().length>0;
  if(!requiredText(passport.authorityRef)||!requiredText(passport.scopeId)||!requiredText(passport.snapshotRef)||!requiredText(passport.subjectRef)||!requiredText(passport.publicKeyFingerprint)||!requiredText(passport.passportRef)){
   return unknown('passport-attestation-binding-incomplete');
  }
  if(passport.authorityRef!==scope.authorityRef||passport.scopeId!==scope.scopeId||passport.snapshotRef!==scope.snapshotRef){
   return unknown('passport-attestation-scope-mismatch');
  }
  if(!requiredText(authority.authorityRef)||!requiredText(authority.scopeId)||!requiredText(authority.subjectRef)||!requiredText(authority.publicKeyFingerprint)||!requiredText(authority.validFrom)||!requiredText(authority.validUntil)||!Object.prototype.hasOwnProperty.call(authority,'revokedAt')){
   return unknown('authority-attestation-binding-incomplete');
  }
  const validFrom=Date.parse(authority.validFrom),validUntil=Date.parse(authority.validUntil);
  const revokedAt=authority.revokedAt===null?null:Date.parse(authority.revokedAt);
  if(authority.authorityRef!==scope.authorityRef||authority.scopeId!==scope.scopeId||authority.subjectRef!==passport.subjectRef||authority.publicKeyFingerprint!==passport.publicKeyFingerprint){
   return unknown('passport-and-authority-identity-do-not-match');
  }
  if(!Number.isFinite(validFrom)||!Number.isFinite(validUntil)||validFrom>cutoff||validUntil<cutoff||
     (authority.revokedAt!==null&&(!Number.isFinite(revokedAt)||revokedAt<=cutoff))){
   return unknown('registrar-authority-not-valid-at-audit-cutoff');
  }
  if(!requiredText(ledger.scopeId)||!requiredText(ledger.snapshotRef)||!requiredText(ledger.headHash)||!requiredText(ledger.checkpointRef)||!requiredText(ledger.witnessRef)||!requiredText(ledger.verifierRef)||
     !Number.isInteger(ledger.sequenceStart)||!Number.isInteger(ledger.sequenceEnd)){
   return unknown('eir-checkpoint-attestation-incomplete');
  }
  if(ledger.scopeId!==scope.scopeId||ledger.snapshotRef!==scope.snapshotRef||
     ledger.sequenceStart!==scope.sequenceStart||ledger.sequenceEnd!==scope.sequenceEnd||
     !/^[a-f0-9]{64}$/i.test(ledger.headHash)){
   return unknown('eir-checkpoint-does-not-bind-declared-audit-snapshot');
  }
  return {
   status:'ADAPTER_ATTESTATIONS_ACCEPTED',
   reason:'adapter-attestations-consistent-for-declared-scope',
   scopeId:scope.scopeId,snapshotRef:scope.snapshotRef,
   receiptCount:coverage.receiptCount,inventoryCount:coverage.inventoryCount,suppliedCount:coverage.suppliedCount,
   passportRef:passport.passportRef,subjectRef:passport.subjectRef,
   checkpointRef:ledger.checkpointRef,witnessRef:ledger.witnessRef,verifierRef:ledger.verifierRef,headHash:ledger.headHash,
   reviewRequired:true,assurance:'ADAPTER_OUTPUTS_CONSISTENT_NOT_AUTHENTICATED_BY_ENGINE',
   limitations:[
    'The engine cannot establish that supplied adapter functions are canonical implementations or independently governed; this is not an authenticated trust decision.',
    'The adapter outputs are structurally consistent with the declared intake scope, but their implementation identity and trust root remain external prerequisites.',
    'It does not prove that evidence never submitted to the registrar exists or that evidence contents are true.',
    'The trust root and checkpoint witness must be governed independently of the registrar being audited.'
   ]
  };
 }catch(error){
  return unknown('trust-adapter-error',error&&error.message?error.message:String(error));
 }
}

function assessControlledDependencyEvidence(observations){
 const validRow=row=>row&&typeof row==='object'&&typeof row.pairId==='string'&&row.pairId.trim()&&typeof row.runId==='string'&&row.runId.trim()&&typeof row.unitRef==='string'&&row.unitRef.trim()&&['TREATMENT','CONTROL'].includes(row.arm)&&typeof row.contextRef==='string'&&row.contextRef.trim()&&typeof row.confoundersRef==='string'&&row.confoundersRef.trim()&&typeof row.protocolRef==='string'&&row.protocolRef.trim()&&['RANDOMIZED','MATCHED','QUASI_EXPERIMENTAL','OTHER'].includes(row.assignmentMethod)&&typeof row.assignmentRef==='string'&&row.assignmentRef.trim()&&typeof row.measurementRef==='string'&&row.measurementRef.trim()&&typeof row.temporalRef==='string'&&row.temporalRef.trim()&&row.intervention&&typeof row.intervention.artifactId==='string'&&row.intervention.artifactId.trim()&&Object.prototype.hasOwnProperty.call(row.intervention,'before')&&Object.prototype.hasOwnProperty.call(row.intervention,'after')&&row.outcome&&typeof row.outcome.artifactId==='string'&&row.outcome.artifactId.trim()&&Object.prototype.hasOwnProperty.call(row.outcome,'before')&&Object.prototype.hasOwnProperty.call(row.outcome,'after');
 const unknown=reason=>({status:'UNKNOWN',reason,reviewRequired:true,assurance:'CAUSAL_EVIDENCE_NOT_PROOF'});
 if(!Array.isArray(observations)||observations.length<4||!observations.every(validRow))return unknown('insufficient-or-invalid-controlled-observations');
 const runIds=observations.map(row=>row.runId);
 if(new Set(runIds).size!==runIds.length)return unknown('duplicate-independent-run-id');
 const unitRefs=observations.map(row=>row.unitRef);
 if(new Set(unitRefs).size!==unitRefs.length)return unknown('reused-experimental-unit');
 if(new Set(observations.map(row=>row.protocolRef)).size!==1||new Set(observations.map(row=>row.assignmentMethod)).size!==1||new Set(observations.map(row=>row.measurementRef)).size!==1)return unknown('experiment-protocol-not-consistent');
 const pairs=new Map();
 observations.forEach(row=>{if(!pairs.has(row.pairId))pairs.set(row.pairId,[]);pairs.get(row.pairId).push(row);});
 if(pairs.size<2||Array.from(pairs.values()).some(rows=>rows.length!==2||new Set(rows.map(row=>row.arm)).size!==2))return unknown('need-at-least-two-complete-matched-pairs');
 const results=[];
 for(const [pairId,rows] of pairs){
  const treatment=rows.find(row=>row.arm==='TREATMENT'),control=rows.find(row=>row.arm==='CONTROL');
  if(treatment.contextRef!==control.contextRef||treatment.confoundersRef!==control.confoundersRef||treatment.protocolRef!==control.protocolRef||treatment.assignmentMethod!==control.assignmentMethod||treatment.assignmentRef!==control.assignmentRef||treatment.measurementRef!==control.measurementRef||treatment.temporalRef!==control.temporalRef||treatment.intervention.artifactId!==control.intervention.artifactId||treatment.outcome.artifactId!==control.outcome.artifactId)return unknown('matched-pair-protocol-context-or-measures-differ');
  if(!sameValue(treatment.intervention.before,control.intervention.before)||!sameValue(treatment.outcome.before,control.outcome.before))return unknown('matched-pair-baselines-differ');
  const treatmentIntervened=!sameValue(treatment.intervention.before,treatment.intervention.after);
  const controlIntervened=!sameValue(control.intervention.before,control.intervention.after);
  if(!treatmentIntervened||controlIntervened)return unknown('invalid-treatment-control-contrast');
  const treatmentOutcomeChanged=!sameValue(treatment.outcome.before,treatment.outcome.after);
  const controlOutcomeChanged=!sameValue(control.outcome.before,control.outcome.after);
  results.push({pairId,treatmentOutcomeChanged,controlOutcomeChanged,effectSignal:treatmentOutcomeChanged&&!controlOutcomeChanged});
 }
 const supported=results.every(row=>row.effectSignal);
 const absent=results.every(row=>!row.treatmentOutcomeChanged&&!row.controlOutcomeChanged);
 return {status:supported?'REPEATED_CONTROLLED_EFFECT_SIGNAL':absent?'NO_EFFECT_OBSERVED':'INCONCLUSIVE',reason:supported?'treatment-outcome-change-repeated-with-matched-controls':absent?'no-outcome-change-observed-in-either-arm':'controlled-results-not-consistent',pairs:results,reviewRequired:!absent,assurance:'CAUSAL_EVIDENCE_NOT_PROOF',protocolStatus:'DECLARATIONS_COMPLETE_NOT_VERIFIED',limitations:['Matched controls reduce but do not eliminate confounding.','Protocol references are declarations; this function does not dereference or authenticate their contents.','Unique run and experimental-unit references do not by themselves establish statistical independence.','The result supports a causal hypothesis; it does not prove causation or generalize beyond the tested context.']};
}
Object.keys(profiles).forEach(songId=>{
 const profile=profiles[songId],direction=profile.direction;
 const identityCheck=validateWorldIdentity(profile);
 if(identityCheck.status!=='PASS')throw new Error('Invalid S32 world identity contract: '+identityCheck.reason);
 skinRegistry[direction.skin]={
  id:direction.skin,version:'1.0.0',songIds:[songId],
  assets:{mode:'inline-css',external:[]},
  capabilities:['architecture','decoration','materials','lighting','palette','composition','motion','timeline-cues'],
  provenance:{kind:'authored-production-profile',profileId:profile.id,source:'js/s32-production-engine.js'},
  direction
 };
});

function registerSkin(definition){
 if(!definition||typeof definition!=='object')return {ok:false,reason:'invalid-definition'};
 const id=String(definition.id||'').trim();
 if(!id)return {ok:false,reason:'missing-id'};
 if(skinRegistry[id])return {ok:false,reason:'duplicate-skin'};
 if(!Array.isArray(definition.songIds)||!definition.songIds.length)return {ok:false,reason:'missing-song-associations'};
 const songIds=Array.from(new Set(definition.songIds));
 if(songIds.some(songId=>!profiles[songId]))return {ok:false,reason:'unknown-song-association'};
 if(!definition.direction||!Array.isArray(definition.direction.cues)||!definition.direction.cues.length)return {ok:false,reason:'missing-direction-cues'};
 for(let i=0;i<definition.direction.cues.length;i++){
  const at=Number(definition.direction.cues[i].at);
  if(!Number.isFinite(at)||at<0)return {ok:false,reason:'invalid-cue-time'};
  if(i>0&&at<Number(definition.direction.cues[i-1].at))return {ok:false,reason:'unsorted-cues'};
 }
 if(Number(definition.direction.cues[0].at)!==0)return {ok:false,reason:'missing-zero-cue'};
 if(!Array.isArray(definition.direction.objects)||!definition.direction.objects.length)return {ok:false,reason:'missing-decoration-catalogue'};
 if(definition.direction.objects.some(item=>!Array.isArray(item)||!String(item[0]||'').trim()))return {ok:false,reason:'invalid-decoration-item'};
 const domestic=/\b(chair|sofa|table|bed|desk|wardrobe|cabinet|furniture|стул|диван|стол|кровать|шкаф|мебель)\b/i;
 if(definition.direction.objects.some(item=>domestic.test(item.join(' '))))return {ok:false,reason:'domestic-interior-object-not-stage-space'};
 const world=definition.direction.world;
 if(!world||!String(world.space||'').trim()||!String(world.transformation||'').trim()||!Array.isArray(world.spatialLayers)||!world.spatialLayers.length||!Array.isArray(world.symbolicMotifs)||!world.symbolicMotifs.length)return {ok:false,reason:'incomplete-world-model'};
 for(const songId of songIds){
  const baseProfile=profiles[songId];
  const continuity=compareWorldProfileContinuity(baseProfile,Object.assign({},baseProfile,{direction:definition.direction}));
  if(continuity.status!=='PASS')return {ok:false,reason:'world-identity-review-required',continuity};
 }
 const skin={
  id,version:String(definition.version||'1.0.0'),songIds,
  assets:definition.assets&&typeof definition.assets==='object'?definition.assets:{},
  capabilities:Array.isArray(definition.capabilities)?definition.capabilities.slice():[],
  provenance:definition.provenance&&typeof definition.provenance==='object'?definition.provenance:{kind:'unspecified'},
  direction:definition.direction
 };
 skinRegistry[id]=skin;
 const control=d.getElementById('s32SkinSelect');if(control)control.dataset.songId='';
 return {ok:true,id};
}

function registerProfile(definition){
 if(!definition||typeof definition!=='object')return {ok:false,reason:'invalid-profile'};
 const id=String(definition.id||'').trim();
 if(!id)return {ok:false,reason:'missing-profile-id'};
 if(profiles[id])return {ok:false,reason:'duplicate-profile'};
 if(!String(definition.title||'').trim())return {ok:false,reason:'missing-title'};
 const script=definition.script,dramaturgy=definition.dramaturgy,direction=definition.direction;
 if(!script||!Array.isArray(script.beats)||!script.beats.length)return {ok:false,reason:'missing-script-beats'};
 if(!dramaturgy||!String(dramaturgy.thesis||'').trim())return {ok:false,reason:'missing-dramaturgical-thesis'};
 if(!Array.isArray(dramaturgy.tension)||!dramaturgy.tension.length)return {ok:false,reason:'missing-dramaturgical-tension'};
 if(!direction||!String(direction.skin||'').trim())return {ok:false,reason:'missing-direction-skin'};
 const ordered=rows=>rows.every((row,i)=>Number.isFinite(Number(row.at))&&Number(row.at)>=0&&(i===0?Number(row.at)===0:Number(row.at)>=Number(rows[i-1].at)));
 if(!ordered(script.beats))return {ok:false,reason:'invalid-script-timeline'};
 if(!ordered(dramaturgy.tension))return {ok:false,reason:'invalid-dramaturgy-timeline'};
 const profile={id,title:String(definition.title),script,dramaturgy,direction,provenance:definition.provenance,identity:definition.identity};
 const identityCheck=validateWorldIdentity(profile);
 if(identityCheck.status!=='PASS')return {ok:false,reason:'incomplete-world-identity',identityCheck};
 profiles[id]=profile;
 const registered=registerSkin({
  id:direction.skin,version:definition.skinVersion||'1.0.0',songIds:[id],
  assets:definition.assets||{},capabilities:definition.capabilities||['architecture','decoration','lighting','materials','composition'],
  provenance:definition.provenance||{kind:'authored-production-profile',profileId:id},
  direction
 });
 if(!registered.ok){delete profiles[id];return registered;}
 return {ok:true,id,skinId:direction.skin};
}

// The authored built-in profile is declared in-place above; register its
// matching skin explicitly so the production page and manual selector use the
// same validated registry path as profiles added at runtime.
Object.keys(profiles).forEach(function(songId){
 const profile=profiles[songId];
 if(!profile||!profile.direction||!profile.direction.skin)return;
 if(skinRegistry[profile.direction.skin])return;
 const result=registerSkin({
  id:profile.direction.skin,
  version:profile.identity&&profile.identity.version||'1.0.0',
  songIds:[songId],
  assets:profile.assets||{},
  capabilities:['architecture','decoration','lighting','materials','composition'],
  provenance:profile.provenance||{kind:'authored-production-profile',profileId:songId},
  direction:profile.direction
 });
 if(!result.ok)throw new Error('Built-in S32 skin registration failed for '+songId+': '+result.reason);
});
function getSkin(skinId){return skinRegistry[skinId]||null;}
function listSkins(){return Object.keys(skinRegistry).map(id=>({id,version:skinRegistry[id].version,songIds:skinRegistry[id].songIds.slice(),capabilities:skinRegistry[id].capabilities.slice(),provenance:skinRegistry[id].provenance}));}
function selectSkin(songId,skinId){
 if(!profiles[songId])return {ok:false,reason:'unknown-song'};
 if(skinId===null||skinId===''){delete manualSelections[songId];return {ok:true,manual:false,skinId:profiles[songId].direction.skin};}
 const skin=getSkin(skinId);
 if(!skin)return {ok:false,reason:'unknown-skin'};
 if(!skin.songIds.includes(songId))return {ok:false,reason:'skin-not-associated'};
 manualSelections[songId]=skinId;
 return {ok:true,manual:true,skinId};
}
function resolveSkin(songId){
 const profile=profiles[songId];if(!profile)return null;
 const manualId=manualSelections[songId];
 const selected=manualId&&getSkin(manualId);
 return {skin:selected||getSkin(profile.direction.skin),manual:!!selected,selectedBy:selected?'manual':'automatic'};
}
let lastInput=null;
function syncSkinControl(songId){
 let select=d.getElementById('s32SkinSelect');
 if(!profiles[songId]){if(select&&select.parentNode)select.parentNode.hidden=true;return;}
 const panel=d.getElementById('panelCtl')||d.getElementById('panelScene');
 if(!panel)return;
 if(!select){
  const wrap=d.createElement('div');wrap.className='s32-skin-control';
  const label=d.createElement('label');label.textContent='Оформление сцены';
  select=d.createElement('select');select.id='s32SkinSelect';select.setAttribute('aria-label','Оформление сцены');
  wrap.appendChild(label);wrap.appendChild(select);panel.appendChild(wrap);
 }
 if(select.parentNode)select.parentNode.hidden=false;
 if(select.dataset.songId!==songId){
  while(select.firstChild)select.removeChild(select.firstChild);
  const automatic=d.createElement('option');automatic.value='';automatic.textContent='Автоматический выбор';select.appendChild(automatic);
  listSkins().filter(skin=>skin.songIds.includes(songId)).forEach(skin=>{const option=d.createElement('option');option.value=skin.id;option.textContent=skin.id+' · '+skin.version;select.appendChild(option);});
  select.dataset.songId=songId;
 }
 select.value=manualSelections[songId]||'';
 select.onchange=function(){const result=selectSkin(songId,select.value||null);if(result.ok&&lastInput)update({songId:lastInput.songId,time:lastInput.time,energy:lastInput.energy});};
}
let styleReady=false;
function ensure(){
 if(!styleReady){const st=d.createElement('style');st.id='s32ProductionEngineStyle';st.textContent=css;d.head.appendChild(st);styleReady=true;}
 let house=d.getElementById('s32House');const canvas=d.getElementById('canvas');
 if(!house&&canvas){house=d.createElement('div');house.id='s32House';house.className='s32-house';house.setAttribute('aria-hidden','true');canvas.appendChild(house);}
 if(house&&!d.getElementById('s32Decor')){const root=d.createElement('div');root.id='s32Decor';root.className='s32-decor';root.setAttribute('aria-hidden','true');house.appendChild(root);}
}
function renderDecor(direction,skinId){
 const root=d.getElementById('s32Decor');if(!root)return;
 if(root.dataset.skinId===skinId)return;
 while(root.firstChild)root.removeChild(root.firstChild);
 const parts={
  portal:[['portal','']],ribs:[['rib','left'],['rib','right']],
  orbit:[['orbit','']],horizon:[['horizon','']],
  crystals:[['crystal','c1'],['crystal','c2'],['crystal','c3']],
  beams:[['beam','left'],['beam','right']],
  botanical:[['branch','']],mist:[['mist','']]
 };
 (direction.objects||[]).forEach(item=>{
  const key=String(item[0]||'');const label=String(item[1]||key);
  const variants=parts[key]||[['custom','']];
  variants.forEach(([kind,side])=>{
   const el=d.createElement('div');el.className='orn '+kind+(side?' '+side:'');
   el.setAttribute('aria-label',label);el.dataset.object=key;
   root.appendChild(el);
  });
 });
 root.dataset.skinId=skinId;
}
function cueAt(cues,t){let cue=cues[0];for(let i=1;i<cues.length&&cues[i].at<=t;i++)cue=cues[i];return cue;}
function update(input){
 input=input||{};lastInput={songId:input.songId,time:input.time||0,energy:input.energy||0};
 const p=profiles[input.songId],canvas=d.getElementById('canvas'),root=d.getElementById('s32Decor');
 if(!p){
  if(root)root.hidden=true;
  if(canvas){delete canvas.dataset.s32Skin;delete canvas.dataset.s32SelectedBy;delete canvas.dataset.s32WorldVersion;}
  syncSkinControl(input.songId);return null;
 }
 const selection=resolveSkin(input.songId);
 if(!selection){
  if(root)root.hidden=true;
  if(canvas){delete canvas.dataset.s32Skin;delete canvas.dataset.s32SelectedBy;delete canvas.dataset.s32WorldVersion;}
  return null;
 }
 ensure();syncSkinControl(input.songId);
 const node=d.getElementById('s32Decor');if(!node)return null;
 renderDecor(selection.skin.direction,selection.skin.id);node.hidden=false;
 const cue=cueAt(selection.skin.direction.cues,Math.max(0,input.time||0));node.dataset.phase=cue.key;
 const house=d.getElementById('s32House');
 if(house){house.style.setProperty('--open',cue.open);house.style.setProperty('--warm',cue.light);house.style.setProperty('--breath',(.35+.65*Math.max(0,Math.min(1,input.energy||0))).toFixed(3));}
 if(canvas){
  canvas.dataset.s32Skin=selection.skin.id;canvas.dataset.s32SelectedBy=selection.selectedBy;canvas.dataset.s32WorldVersion=selection.skin.version;
  canvas.style.setProperty('--s32-pulse',(0.35+.65*Math.max(0,Math.min(1,input.energy||0))).toFixed(3));
  canvas.style.setProperty('--s32-production-scale',cue.scale);
 }
 return {scriptBeat:cue.key,dramaturgicalThesis:p.dramaturgy.thesis,world:selection.skin.direction.world,
  visualSkin:selection.skin.id,manualAvailable:true,selectedBy:selection.selectedBy,skinVersion:selection.skin.version,
  worldIdentity:{unitId:p.identity.unitId,status:p.identity.status,assurance:'STRUCTURAL_CONTRACT_ONLY'},provenanceStatus:p.provenance.status};
}
w.S32_PRODUCTION_ENGINE={version:'1.8.2',profiles,skinRegistry,registerProfile,registerSkin,listSkins,getSkin,selectSkin,resolveSkin,syncSkinControl,validateWorldIdentity,compareWorldProfileContinuity,assessParentArtifactFreshness,assessProductionGateReadiness,detectUndeclaredDependencySignals,assessControlledDependencyEvidence,assessEvidenceRecordIntegrity,assessEvidenceProvenanceGraph,assessEvidenceIndependence,auditEvidenceSetStructure,auditEvidenceIntakeCoverage,assessEvidenceIntakeTrust,update,ensure,renderDecor};
})(window,document);
